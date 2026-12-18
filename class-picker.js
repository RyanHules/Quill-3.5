// class-picker.js — Class + level lookup that auto-fills BAB and saves
// from the SQLite database. Designed to coexist with the existing
// free-form `#char-class` textarea so manual multi-class entries keep
// working.
//
// UI added to the page (next to the Class & Level textarea):
//   #class-lookup           (input)    — class autocomplete
//   #class-lookup-level     (input)    — level number 1-20+
//   #class-lookup-apply     (button)   — explicit apply
//   #class-info             (div)      — preview panel
//   <datalist id="class-options">      — autocomplete options
//
// Existing fields written:
//   #bab-1            — Base Attack Bonus (highest), from progression
//   #fort-base        — Fortitude base save
//   #ref-base         — Reflex base save
//   #will-base        — Will base save
//   #char-class       — appended (or set, if empty) with "ClassName Level"
//   #char-level       — set if currently empty
//
// BAB/save progression formulas (PHB):
//   BAB good   = level
//   BAB avg    = floor(level * 3/4)
//   BAB poor   = floor(level / 2)
//   Save good  = 2 + floor(level / 2)
//   Save poor  = floor(level / 3)

(function () {
  if (!window.DB) {
    console.warn('[class-picker] DB module not loaded');
    return;
  }

  // Map from lowercase class name → array of class_table rows.
  let classIndex = new Map();

  // Default spellcasting/manifesting ability for known classes. Used to
  // pre-select the .sc-ability dropdown when auto-creating a Spells tab.
  // Classes not in this map get an empty ability (user fills in).
  const SPELLCASTING_ABILITY = {
    'Wizard': 'INT', 'Sorcerer': 'CHA', 'Bard': 'CHA',
    'Cleric': 'WIS', 'Druid': 'WIS',
    'Paladin': 'WIS', 'Ranger': 'WIS',
    'Hexblade': 'CHA', 'Warmage': 'CHA',
    'Beguiler': 'INT', 'Dread Necromancer': 'CHA',
    'Healer': 'WIS', 'Spirit Shaman': 'WIS',
    'Wu Jen': 'INT', 'Shugenja': 'CHA',
    'Duskblade': 'INT', 'Sohei': 'WIS',
    'Apostle of Peace': 'WIS', 'Assassin': 'INT',
    'Blackguard': 'WIS',
    // Psionic MANIFESTING abilities. Same field on the panel (the .psi-ability
    // dropdown), so they live in the same map. Each corpus-verified off the
    // class's own power-save-DC line rather than assumed — Lurk is INT, not
    // the CHA a "sneaky psionic rogue" reads like:
    //   XPH  "…+ the psion's Intelligence modifier"          (Psion)
    //        "…+ the psychic warrior's Wisdom modifier"      (Psychic Warrior)
    //        "…+ the wilder's Charisma modifier"             (Wilder)
    //   CPsi "…+ the ardent's Wis modifier"                  (Ardent)
    //        "…+ the lurk's Int modifier"                    (Lurk)
    //        "…+ the divine mind's Wis"                      (Divine Mind)
    //        "…+ the erudite's Int"                          (Erudite)
    // Soulknife is deliberately absent — it manifests no powers.
    'Psion': 'INT', 'Psychic Warrior': 'WIS', 'Wilder': 'CHA',
    'Ardent': 'WIS', 'Lurk': 'INT', 'Divine Mind': 'WIS', 'Erudite': 'INT',
  };

  // (SPELL_CLASS_VARIANTS removed 2026-07-13 — it existed only to derive the
  // per-class spells_per_day offset from spell_class_level's MIN(level). The DB
  // now emits 10-column absolute-level arrays, so getSpellLevelOffset is always
  // 0 and the class-name variant map is no longer needed.)

  // Classes that grant power points / power-known progressions. Used to
  // auto-create a Psionics tab even when the parsed `class_level` rows
  // are sparse (the parser missed PP/known columns for most psionic
  // classes — flagged in TODO.md under "DB / Parser Data Quality").
  const PSIONIC_CLASSES = new Set([
    'Psion', 'Wilder', 'Psychic Warrior', 'Ardent', 'Erudite',
    'Lurk', 'Divine Mind', 'Soulknife',
  ]);

  // Tome of Battle martial adept classes — get a Maneuvers tab.
  const MARTIAL_ADEPT_CLASSES = new Set([
    'Crusader', 'Warblade', 'Swordsage',
  ]);

  // Class-skill lists per PHB. Special tokens:
  //   "Knowledge (all)"  → expand to every Knowledge subtype
  //   "Craft" / "Perform" / "Profession" (alone) → tick all currently-
  //   added subtype entries for that base skill (auto-ticking new
  //   entries the user adds later isn't supported in MVP).
  // Skill names match `.skill-name` text content from skills.js (which
  // matches data.js entries — Knowledge subtypeLabels: Arcana,
  // Arch. & Eng., Dungeoneering, Geography, History, Local, Nature,
  // Nobility, The Planes, Religion).
  const CLASS_SKILLS = {
    'Barbarian': [
      'Climb','Craft','Handle Animal','Intimidate','Jump','Listen','Ride',
      'Survival','Swim',
    ],
    'Bard': [
      'Appraise','Balance','Bluff','Climb','Concentration','Craft',
      'Decipher Script','Diplomacy','Disguise','Escape Artist',
      'Gather Information','Hide','Jump','Knowledge (all)','Listen',
      'Move Silently','Perform','Profession','Sense Motive',
      'Sleight of Hand','Speak Language','Spellcraft','Swim','Tumble',
      'Use Magic Device',
    ],
    'Cleric': [
      'Concentration','Craft','Diplomacy','Heal','Knowledge (Arcana)',
      'Knowledge (History)','Knowledge (Religion)','Knowledge (The Planes)',
      'Profession','Spellcraft',
    ],
    'Druid': [
      'Concentration','Craft','Diplomacy','Handle Animal','Heal',
      'Knowledge (Nature)','Listen','Profession','Ride','Spellcraft',
      'Spot','Survival','Swim',
    ],
    'Fighter': [
      'Climb','Craft','Handle Animal','Intimidate','Jump','Ride','Swim',
    ],
    'Monk': [
      'Balance','Climb','Concentration','Craft','Diplomacy','Escape Artist',
      'Hide','Jump','Knowledge (Arcana)','Knowledge (Religion)','Listen',
      'Move Silently','Perform','Profession','Sense Motive','Spot','Swim',
      'Tumble',
    ],
    'Paladin': [
      'Concentration','Craft','Diplomacy','Handle Animal','Heal',
      'Knowledge (Nobility)','Knowledge (Religion)','Profession','Ride',
      'Sense Motive',
    ],
    'Ranger': [
      'Climb','Concentration','Craft','Handle Animal','Heal','Hide','Jump',
      'Knowledge (Dungeoneering)','Knowledge (Geography)',
      'Knowledge (Nature)','Listen','Move Silently','Profession','Ride',
      'Search','Spot','Survival','Swim','Use Rope',
    ],
    'Rogue': [
      'Appraise','Balance','Bluff','Climb','Craft','Decipher Script',
      'Diplomacy','Disable Device','Disguise','Escape Artist','Forgery',
      'Gather Information','Hide','Intimidate','Jump','Knowledge (Local)',
      'Listen','Move Silently','Open Lock','Perform','Profession','Search',
      'Sense Motive','Sleight of Hand','Spot','Swim','Tumble',
      'Use Magic Device','Use Rope',
    ],
    'Sorcerer': [
      'Bluff','Concentration','Craft','Knowledge (Arcana)','Profession',
      'Spellcraft',
    ],
    'Wizard': [
      'Concentration','Craft','Decipher Script','Knowledge (all)',
      'Profession','Spellcraft',
    ],
    // Common alt/PrC casters and martials that show up in CLASS_ABILITY:
    'Hexblade': [
      'Bluff','Concentration','Craft','Diplomacy','Intimidate','Knowledge (Arcana)',
      'Profession','Ride','Sense Motive','Spellcraft',
    ],
    'Warmage': [
      'Concentration','Craft','Intimidate','Knowledge (Arcana)','Knowledge (History)',
      'Profession','Spellcraft',
    ],
    'Beguiler': [
      'Bluff','Concentration','Craft','Decipher Script','Diplomacy','Disguise',
      'Escape Artist','Forgery','Gather Information','Hide','Intimidate',
      'Knowledge (Arcana)','Knowledge (Local)','Listen','Move Silently',
      'Profession','Search','Sense Motive','Sleight of Hand','Speak Language',
      'Spellcraft','Spot','Use Magic Device',
    ],
    'Dread Necromancer': [
      'Bluff','Concentration','Craft','Decipher Script','Disguise','Hide',
      'Intimidate','Knowledge (Arcana)','Knowledge (Religion)','Profession',
      'Spellcraft',
    ],
    'Healer': [
      'Concentration','Craft','Diplomacy','Handle Animal','Heal',
      'Knowledge (Nature)','Knowledge (Religion)','Profession','Spellcraft',
    ],
    'Spirit Shaman': [
      'Concentration','Craft','Diplomacy','Heal','Knowledge (Nature)',
      'Knowledge (Religion)','Listen','Profession','Spellcraft','Spot','Survival',
      'Swim',
    ],
    'Duskblade': [
      'Climb','Concentration','Craft','Intimidate','Jump','Knowledge (Arcana)',
      'Ride','Sense Motive','Spellcraft','Swim',
    ],
    'Crusader': [
      'Climb','Concentration','Craft','Diplomacy','Intimidate','Jump',
      'Knowledge (Religion)','Profession','Sense Motive','Swim',
    ],
    'Warblade': [
      'Balance','Climb','Craft','Hide','Intimidate','Jump','Knowledge (History)',
      'Martial Lore','Move Silently','Search','Swim','Tumble',
    ],
    'Swordsage': [
      'Balance','Concentration','Craft','Diplomacy','Hide','Intimidate','Jump',
      'Knowledge (History)','Knowledge (Local)','Knowledge (Nature)',
      'Knowledge (Religion)','Listen','Martial Lore','Move Silently','Profession',
      'Sense Motive','Swim','Tumble',
    ],
    'Psion': [
      'Concentration','Craft','Knowledge (Psionics)','Profession','Psicraft',
    ],
    'Wilder': [
      'Autohypnosis','Bluff','Concentration','Craft','Intimidate','Jump',
      'Knowledge (Psionics)','Listen','Profession','Psicraft','Spot','Swim',
    ],
    'Psychic Warrior': [
      'Autohypnosis','Climb','Concentration','Craft','Handle Animal','Jump',
      'Knowledge (Psionics)','Profession','Ride','Search','Swim',
    ],
  };

  // Spellcasting type per class. Primary source is the DB
  // (`entry.data.spellcasting.class_type`, populated by
  // `_class_metadata.py` at build time). The `_FALLBACK_*` map below
  // is a defensive backstop for legacy data — if a class entry was
  // built before the metadata merge landed, we still want the picker
  // to work. Access via `getClassType(name)` (defined below).
  //
  // Value shape: string `'arcane'` / `'divine'` / `'psionic'` OR an
  // array `['arcane', 'divine']` for dual-list casters (Sha'ir's gen
  // fetches from both arcane and divine lists).
  const _FALLBACK_SPELLCASTING_TYPE = {
    'Wizard': 'arcane',  'Sorcerer': 'arcane',  'Bard': 'arcane',
    'Hexblade': 'arcane','Warmage': 'arcane',   'Beguiler': 'arcane',
    'Dread Necromancer': 'arcane', 'Wu Jen': 'arcane',
    'Duskblade': 'arcane', 'Assassin': 'arcane',
    "Sha'ir": ['arcane', 'divine'],  // Dragon Compendium gen-fetched casting from both lists
    'Spellthief': 'arcane',     // Complete Adventurer
    'Jester': 'arcane',         // Dragon Compendium
    'Death Master': 'arcane',   // Dragon Compendium
    'Magewright': 'arcane',     // Eberron Campaign Setting (NPC class — wizard-style prep)
    'Cleric': 'divine',  'Druid': 'divine',
    'Paladin': 'divine', 'Ranger': 'divine',
    'Mystic Ranger': 'divine',  // Dragon Magazine #336 variant ranger (earlier, deeper divine casting)
    'Despot': 'divine',         // Dragon Magazine #312 paladin variant (own 1st-4th divine spell list)
    'Healer': 'divine',  'Shugenja': 'divine',
    'Spirit Shaman': 'divine', 'Sohei': 'divine',
    'Apostle of Peace': 'divine', 'Blackguard': 'divine',
    'Archivist': 'divine',      // Heroes of Horror
    'Favored Soul': 'divine',   // Complete Divine
    'Urban Druid': 'divine',    // Dragon Compendium
    'Psion': 'psionic', 'Wilder': 'psionic',
    'Psychic Warrior': 'psionic', 'Ardent': 'psionic',
    'Erudite': 'psionic',
    // CPsi classes — added 2026-05-16 after normalize_cpsi_classes.py
    // converted their data to canonical shape; the audit test then
    // surfaced them as "looks like spellcaster but not in fallback".
    'Divine Mind': 'psionic', 'Lurk': 'psionic',
    // UA generic Spellcaster (v3 walk 2026-06-27): picks its spell list at
    // creation (cleric/druid/sorcerer-wizard), so it can be arcane or divine.
    'Spellcaster (Generic Class)': ['arcane', 'divine'],
  };

  // Casting style per class. Primary source is the DB
  // (`entry.data.spellcasting.style`, populated by `_class_metadata.py`
  // at build time). Fallback map below for legacy data. Access via
  // `getCasterStyle(name)`.
  //
  // Used by PrCs that require specific styles (e.g. Ultimate Magus
  // requires one prepared + one spontaneous arcane caster). Values:
  // 'prepared' (spellbook/list, daily preparation), 'spontaneous'
  // (fixed known list, cast freely), 'manifesting' (psionic).
  //
  // Sha'ir is classified 'prepared' because its gens fetch specific
  // spells per day and "remain memorized until cast" — mechanically the
  // closest analogue to preparation, even though the source list is
  // open. (If the player wants to treat Sha'ir as the spontaneous
  // partner in an Ultimate Magus build, the per-level UI still lets
  // them advance Sha'ir; this flag only gates which eligible classes
  // are shown in each "prepared" / "spontaneous" slot.)
  const _FALLBACK_CASTER_STYLE = {
    // Arcane prepared
    'Wizard': 'prepared',
    'Wu Jen': 'prepared',
    'Death Master': 'prepared',
    // Assassin is SPONTANEOUS: "An assassin casts spells just as a bard does" (DMG
    // p.181). It sat here as prepared until 2026-12-18; the DB's _class_metadata
    // said the same, and both moved together (entry flag fmx5ha382-dpd6).
    'Assassin': 'spontaneous',
    'Magewright': 'prepared',   // Eberron CS NPC class — prepares spells as a wizard (no spellbook)
    // Arcane spontaneous (incl. "fixed list" spontaneous casters)
    'Sorcerer': 'spontaneous',
    'Bard': 'spontaneous',
    'Hexblade': 'spontaneous',
    'Warmage': 'spontaneous',
    'Beguiler': 'spontaneous',
    'Dread Necromancer': 'spontaneous',
    'Duskblade': 'spontaneous',
    'Spellthief': 'spontaneous',
    'Jester': 'spontaneous',
    // Divine prepared
    'Cleric': 'prepared',
    'Druid': 'prepared',
    'Paladin': 'prepared',
    'Ranger': 'prepared',
    'Mystic Ranger': 'prepared',  // Dragon Magazine #336 variant ranger (divine, prepared)
    'Despot': 'prepared',         // Dragon Magazine #312 paladin variant (divine, prepared)
    'Archivist': 'prepared',
    // (Shugenja moved to spontaneous below — DB description confirms
    // "spontaneously without preparation".)
    'Sohei': 'prepared',
    'Urban Druid': 'prepared',
    'Apostle of Peace': 'prepared',
    'Blackguard': 'prepared',
    // Divine spontaneous
    'Favored Soul': 'spontaneous',
    'Spirit Shaman': 'spontaneous',
    'Healer': 'spontaneous',
    'Shugenja': 'spontaneous',
    // Dual arcane/divine
    "Sha'ir": 'prepared',
    'Spellcaster (Generic Class)': 'spontaneous',  // UA — casts as a sorcerer (Table 2-9 spells known)
  };

  // Primary source is the DB (`entry.data.advancement`, populated by
  // `_class_metadata.py` at build time). The `_FALLBACK_*` map is a
  // defensive backstop for legacy data; access via
  // `getAdvancementSpec(name)`.
  //
  // PrCs whose `class_level.special` text doesn't include the
  // "+1 level of existing X spellcasting class" marker (parser missed
  // it, or the rules text only appears in the class description).
  // Each entry:
  //   { types: ['arcane'|'divine'|'psionic'|'any', …],
  //     advancesAllLevels: bool,
  //     nonAdvancingLevels: [int, …]    // optional
  //     nonAdvancingLevelsByType: { type: [int, …] }  // optional, per track
  //     perLevelChoice: bool,            // optional — Ultimate Magus
  //     requiresStyles: ['prepared'|'spontaneous', …]  // optional
  //     allowsMultiAdvance: bool         // optional — multi-target/level
  //     choice: 'one'                    // optional — types are alternatives
  //   }
  // - advancesAllLevels=true means the PrC's full level count is the
  //   advancement count (Mystic Theurge, Archmage, Loremaster, …).
  // - nonAdvancingLevels lists PrC levels that DON'T grant caster
  //   advancement (e.g. Sand Shaper: levels 1 and 9). Effective
  //   advancement = picked_level - count(nonAdvancingLevels ≤ picked_level).
  // - perLevelChoice=true means each non-skip PrC level is allocated
  //   independently by the player. UI builds one row of target pickers
  //   per non-skip level; advancement is stored on the entry as
  //   `advancementSlots: [{prcLevel, targets:[…]}, …]`.
  // - requiresStyles names the CASTER_STYLE values that must each have
  //   at least one matching class in pickedClasses (Ultimate Magus
  //   needs one 'prepared' and one 'spontaneous' arcane caster).
  // - allowsMultiAdvance=true means the player can pick MORE THAN ONE
  //   target per slot (UM: both prepared + spontaneous at the same
  //   level). Without this flag, each slot accepts exactly one target.
  // - choice='one' means the PrC advances a SINGLE existing class drawn from
  //   any of the listed types (Sanctified Mind: "+1 level of existing divine
  //   spellcasting class or manifesting class"). Without it, two entries in
  //   `types` mean DUAL-track — one class of EACH type, like Mystic Theurge —
  //   and there was no way to say "one class, from these types".
  const _FALLBACK_HARDCODED_ADVANCERS = {
    'Mystic Theurge':   { types: ['arcane', 'divine'], advancesAllLevels: true },
    'Archmage':         { types: ['arcane'],           advancesAllLevels: true },
    'Loremaster':       { types: ['any'],              advancesAllLevels: true },
    'Arcane Trickster': { types: ['any'],              advancesAllLevels: true },
    'Acolyte of the Skin': { types: ['arcane'],        advancesAllLevels: true },
    'Alienist':         { types: ['arcane'],           advancesAllLevels: true },
    'Anima Mage':       { types: ['arcane'],           advancesAllLevels: true },
    'Argent Savant':    { types: ['arcane'],           advancesAllLevels: true },
    // NOT here: Blighter and Ur-Priest (Complete Divine). Both cast from their
    // OWN spells_per_day table (indexed by class level), so they don't advance
    // a prior class — a class either has its own table or advances another's.
    // The DB metadata dropped their (wrong) advancement spec; detectSpellAdvance
    // ment's own-table guard is the belt-and-suspenders. Ur-Priest's +½-other-
    // caster-levels CL boost is a special rule (applyUrPriestCasterLevel), not
    // standard advancement.
    'Contemplative':    { types: ['divine'],           advancesAllLevels: true },
    // NOT here: Dragon Disciple (DMG). It gains BONUS SPELLS "as if from having
    // a high ability score" (DMG Table 6-7), not caster levels, and the DB
    // dropped its advancement row on 2026-10-21. Because getAdvancementSpec
    // falls back HERE whenever the DB entry has no advancement, leaving this
    // row in would have re-granted ten arcane caster levels. Do not re-add it.
    'Dweomerkeeper':    { types: ['divine'],           advancesAllLevels: true },
    // NOT here: Hierophant (DMG / FRCS). Its levels "do not advance spell
    // progression in the character's base class" (DMG L23775); they only stack
    // for CASTER LEVEL, which the DB carries as caster_level_rule full_of_base.
    // Removed from the DB 2026-10-21 for the same reason as Dragon Disciple.
    'Hospitaler':       { types: ['divine'],           advancesAllLevels: true },
    'Mage of the Arcane Order': { types: ['arcane'],   advancesAllLevels: true },
    'Master Specialist': { types: ['arcane'],          advancesAllLevels: true },
    'Sacred Exorcist':  { types: ['divine'],           advancesAllLevels: true },
    'Shadowcraft Mage': { types: ['arcane'],           advancesAllLevels: true },
    'Thaumaturgist':    { types: ['divine'],           advancesAllLevels: true },
    'True Necromancer': { types: ['arcane', 'divine'], advancesAllLevels: true },
    // Unapproachable East: durthan advances arcane casting at every
    // level via "Spells per Day/Spells Known" feature (no canonical
    // marker in the parsed class_table).
    'Durthan':          { types: ['arcane'],           advancesAllLevels: true },
    // Sandstorm: sand shaper advances arcane casting at every level
    // EXCEPT 1st and 9th — those are the "PrC entry" and "capstone"
    // levels respectively.
    'Sand Shaper':      { types: ['arcane'],           advancesAllLevels: true,
                          nonAdvancingLevels: [1, 9] },
    // Additional PrCs whose class_table.special doesn't carry the
    // canonical "+1 level of existing X spellcasting class" marker
    // (the parser missed it; the advancement language only appears in
    // the class_features prose). Audited 2026-05-15 via
    // `tests/test_pickers.js` and added below to keep that audit
    // green going forward.
    'Arachnomancer':         { types: ['any'],     advancesAllLevels: true,
                               nonAdvancingLevels: [2, 5, 8, 9, 10] },
    'Black Flame Zealot':    { types: ['divine'],  advancesAllLevels: true },
    'Church Inquisitor':     { types: ['divine'],  advancesAllLevels: true },
    'Daggerspell Mage':      { types: ['arcane'],  advancesAllLevels: true },
    'Daggerspell Shaper':    { types: ['divine'],  advancesAllLevels: true },
    'Entropomancer':         { types: ['divine'],  advancesAllLevels: true },
    'Exalted Arcanist':      { types: ['arcane'],  advancesAllLevels: true },
    'Eye of Lolth':          { types: ['divine'],  advancesAllLevels: true },
    'Fist of Raziel':        { types: ['divine'],  advancesAllLevels: true },
    'Fochlucan Lyrist':      { types: ['arcane', 'divine'], advancesAllLevels: true },
    'Insidious Corruptor':   { types: ['any'],     advancesAllLevels: true },
    'Lion of Talisid':       { types: ['divine'],  advancesAllLevels: true },
    'Lord of Tides':         { types: ['divine'],  advancesAllLevels: true },
    'Maester':               { types: ['any'],     advancesAllLevels: true },
    'Master of the Yuirwood': { types: ['arcane'], advancesAllLevels: true },
    'Mythic Exemplar':       { types: ['any'],     advancesAllLevels: true },
    'Ollam':                 { types: ['arcane'],  advancesAllLevels: true },
    'Prophet of Erathaol':   { types: ['divine'],  advancesAllLevels: true },
    'Raumathari Battlemage': { types: ['arcane'],  advancesAllLevels: true,
                               nonAdvancingLevels: [5] },
    'Scion of Tem-Et-Nu':    { types: ['divine'],  advancesAllLevels: true },
    'Sentinel of Bharrai':   { types: ['divine'],  advancesAllLevels: true },
    'Shadowbane Stalker':    { types: ['divine'],  advancesAllLevels: true,
                               nonAdvancingLevels: [4, 9] },
    'Shadowmind':            { types: ['psionic'], advancesAllLevels: true },
    'Skylord':               { types: ['divine'],  advancesAllLevels: true },
    'Swanmay':               { types: ['divine'],  advancesAllLevels: true },
    'Talontar Blightlord':   { types: ['divine'],  advancesAllLevels: true,
                               nonAdvancingLevels: [6, 10] },
    'Troubadour of Stars':   { types: ['arcane'],  advancesAllLevels: true },
    'Ultimate Magus':        { types: ['arcane'],  advancesAllLevels: true,
                               // UM advances at EVERY level, but:
                               //   - L1, 4, 7: auto-advance the LOWER
                               //     of the two arcane classes
                               //     (tie-break = player choice).
                               //   - All other levels: player picks
                               //     +1 prepared, +1 spontaneous, or
                               //     both.
                               // Requires one prepared and one
                               // spontaneous arcane caster.
                               perLevelChoice: true,
                               requiresStyles: ['prepared', 'spontaneous'],
                               allowsMultiAdvance: true,
                               autoAdvanceLowerLevels: [1, 4, 7] },
    'Virtuoso':              { types: ['arcane'],  advancesAllLevels: true },
    'Walker in the Waste':   { types: ['divine'],  advancesAllLevels: true,
                               nonAdvancingLevels: [1, 10] },
    // Epic Level Handbook epic PrCs that advance spellcasting via the
    // standard Spells per Day class feature (their class_table.special
    // entries don't carry the canonical "+1 level of existing X
    // spellcasting class" marker because each level's special column is
    // dedicated to class-feature names like "Uncanny location" or
    // "Granted domain"). The advancement is described only in prose.
    'Agent Retriever':       { types: ['any'],     advancesAllLevels: true },
    'Cosmic Descryer':       { types: ['any'],     advancesAllLevels: true,
                               nonAdvancingLevels: [1, 3, 5, 7, 9] },
    'Divine Emissary':       { types: ['divine'],  advancesAllLevels: true },
    'High Proselytizer':     { types: ['divine'],  advancesAllLevels: true,
                               nonAdvancingLevels: [1, 3, 5, 7, 9] },
    // Races of the Wild: advancement lives only in the class_features
    // "Spellcasting" prose (no class_table marker). Mirror of
    // _class_metadata.ADVANCEMENT_METADATA; added 2026-05-28.
    'Arcane Hierophant':     { types: ['arcane', 'divine'], advancesAllLevels: true },
    'Luckstealer':           { types: ['any'],     advancesAllLevels: true,
                               nonAdvancingLevels: [1, 7, 10] },
    'Ruathar':               { types: ['any'],     advancesAllLevels: true },
  };

  // Tome of Battle maneuver-advancement metadata. Parallel to
  // _FALLBACK_HARDCODED_ADVANCERS but for ToB initiator-level /
  // maneuvers-known advancement. Lives in its own map because ToB PrCs
  // typically advance maneuvers on a DIFFERENT schedule than spells —
  // e.g. Ruby Knight Vindicator advances divine casting at every level
  // except 1 and 6, but only advances maneuvers at EVEN levels.
  //
  // Primary source is the DB (`entry.data.maneuver_advancement`,
  // populated by `_class_metadata.py::MANEUVER_ADVANCEMENT_METADATA` at
  // build time). This fallback covers older DBs / missing-build cases.
  //
  // Schema:
  //   advancingLevels: [int, …]  — PrC levels that grant +1 IL to the
  //       picked base ToB class.
  //   disciplines: [str, …]      — optional discipline whitelist.
  //       Recorded for future maneuver-picker integration, not consumed
  //       by the IL advancement walk.
  // Invocation-advancement metadata (Warlock-style pillar). Parallels
  // `_FALLBACK_HARDCODED_ADVANCERS` / `_FALLBACK_MANEUVER_ADVANCERS`
  // but tracks invocations-known / grade-access advancement of a
  // base invocation-using class (Warlock today; Dragonfire Adept once
  // extracted). Three PrCs use this pillar:
  //
  //   * Eldritch Disciple  (CMage) — advances invocations at every PrC level
  //   * Eldritch Theurge   (CMage) — advances invocations AT every PrC level
  //                                  (also advances arcane casting via the
  //                                  separate spell pillar — dual-pillar PrC)
  //   * Demonbinder        (DotU)  — advances invocations at L2-L10 (skips L1)
  //
  // No "advancing-types" axis because there's only one invocation-track
  // base class in the current DB (Warlock). When DFA gets extracted,
  // advancement still resolves to "the picked base invocation-user".
  // ⚠ KEEP THIS IN STEP WITH THE DB. It is the fallback used whenever the
  // DB metadata lookup yields nothing, and a PrC missing from BOTH advances
  // nothing at all — silently. The symptom is precise and looks like a
  // different bug entirely: the invocation panel and the eldritch-blast
  // damage row fall back to the BASE class's progression, exactly as though
  // the prestige levels were not there.
  //
  // Hellfire Warlock was absent here while carrying `invocation_advancement`
  // in the DB (report rmtbqw7ib, added 2026-09-01). The DB path resolves it
  // correctly — verified at W11 → +HFW3 → W12, which is CL 11/14/15 and
  // 6d6/7d6/7d6 — so this closes the one route that reproduces the report
  // rather than a confirmed cause.
  //
  // The four the DB carries today: Demonbinder (DotU), Eldritch Disciple and
  // Eldritch Theurge (CMage), Hellfire Warlock (FC2). Query to re-check:
  //   SELECT name FROM entry
  //    WHERE json_extract(data,'$.invocation_advancement') IS NOT NULL;
  const _FALLBACK_INVOCATION_ADVANCERS = {
    'Eldritch Disciple': {
      advancingLevels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    },
    'Eldritch Theurge': {
      advancingLevels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    },
    'Demonbinder': {
      advancingLevels: [2, 3, 4, 5, 6, 7, 8, 9, 10],
    },
    // FC2: all three levels advance the invocation-using class, alongside its
    // own separate "Hellfire blast +2d6/+4d6/+6d6" rider.
    'Hellfire Warlock': {
      advancingLevels: [1, 2, 3],
    },
  };

  // Base invocation-using classes. Two axes use this set: (1) auto-create
  // an Invocations sub-tab in ensureCasterTab when one is applied, and
  // (2) resolve the target of invocation-advancement PrCs (Eldritch
  // Theurge / Eldritch Disciple / Demonbinder). Both Warlock and
  // Dragonfire Adept (Dragon Magic) are base invocation users; Hellfire
  // Warlock and the rest are PrCs that require one of these as a base.
  const INVOCATION_USING_CLASSES = new Set([
    'Warlock', 'Dragonfire Adept',
  ]);

  // Mystery-advancement metadata (ToM shadowcaster pillar). Parallels
  // the spell / maneuver / invocation pillars. Three PrCs use it today:
  //
  //   * Child of Night (ToM) — same wording and schedule as Master of
  //     Shadow ("a casting class to which you belonged", L2-L10). Added
  //     2026-11-15 with its DB spec (_class_metadata).
  //   * Master of Shadow (ToM) — advances mysteries L2-L10 (skips L1).
  //     Source phrasing is "casting class to which you belonged"
  //     (generic — could also mean an arcane caster); we route to
  //     the mystery pillar because Shadowcaster is the canonical
  //     build per source material.
  //   * Noctumancer (ToM) — DUAL-pillar PrC. Advances both mystery
  //     AND arcane casting at every level. Has BOTH `mystery_-
  //     advancement` and the spell-pillar `advancement` set.
  const _FALLBACK_MYSTERY_ADVANCERS = {
    'Child of Night':   { advancingLevels: [2, 3, 4, 5, 6, 7, 8, 9, 10] },
    'Master of Shadow': { advancingLevels: [2, 3, 4, 5, 6, 7, 8, 9, 10] },
    'Noctumancer':      { advancingLevels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  };

  // Base mystery-using classes — the targets of mystery-advancement
  // PrCs. Today just Shadowcaster; expand if future books add more.
  const MYSTERY_USING_CLASSES = new Set([
    'Shadowcaster',
  ]);

  // Base vestige-binding classes — get a Vestige Binding ("binding")
  // sub-tab. Today just Binder; the binder PrCs (Anima Mage, Fiendbinder,
  // Knight of the Sacred Seal, Scion of Dantalion, Tenebrous Apostate,
  // Witchborn Binder, Nar Demonbinder) all require Binder as their base,
  // so the base-class wiring covers every vestige character. Parallel to
  // INVOCATION_USING_CLASSES / MYSTERY_USING_CLASSES / PSIONIC_CLASSES /
  // MARTIAL_ADEPT_CLASSES; consumed by ensureCasterTab.
  const VESTIGE_USING_CLASSES = new Set([
    'Binder',
  ]);

  // Incarnum meldshaper classes (Magic of Incarnum). These don't get a
  // Spells sub-tab — soulmelds live on the Equipment tab's magic-item
  // slots — but their class_table carries {soulmelds, essentia,
  // chakra_binds} per level, which we copy into the Equipment tab's
  // soulmeld counter fields on apply (populateIncarnumCounts).
  const INCARNUM_CLASSES = new Set([
    'Totemist', 'Incarnate', 'Soulborn',
  ]);

  // Meldshaping-advancement metadata (Magic of Incarnum pillar, 2026-12-08).
  // Parallels the invocation / mystery pillars, and is the fallback for an
  // older DB blob; the DB's `meldshaping_advancement` is primary (derived from
  // each table's "+1 level of existing meldshaping class" cells). The levels
  // advance the base meldshaper (INCARNUM_CLASSES above, "the three
  // meldshaping classes", magic_of_incarnum_oef.txt L1777-1782) "as if you had
  // gained a level in the meldshaping class": meldshaper level, soulmelds,
  // chakra binds and essentia pool.
  //
  // Not here: Necrocarnate. It raises meldshaper LEVEL only
  // (magic_of_incarnum_oef.txt L14045-14051), which the DB ships as
  // `meldshaper_level_rule`; meldshaperLevelOf reads that, and the soulmeld /
  // essentia / bind counts never do.
  // Query to re-check: SELECT name FROM entry
  //    WHERE json_extract(data,'$.meldshaping_advancement') IS NOT NULL;
  const _FALLBACK_MELDSHAPING_ADVANCERS = {
    'Ironsoul Forgemaster': { advancingLevels: [2, 3, 4, 5, 6, 7, 8, 9, 10] },
    'Sapphire Hierarch':    { advancingLevels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    'Soulcaster':           { advancingLevels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    'Totem Rager':          { advancingLevels: [2, 3, 4, 5, 7, 8, 9, 10] },
    'Witchborn Binder':     { advancingLevels: [1, 3, 5, 7, 9, 10] },
    'Soul Manifester':      { advancingLevels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  };

  const _FALLBACK_MANEUVER_ADVANCERS = {
    'Ruby Knight Vindicator': {
      advancingLevels: [2, 4, 6, 8, 10],
      disciplines: ['Devoted Spirit', 'Shadow Hand',
                    'Stone Dragon', 'White Raven'],
    },
    'Jade Phoenix Mage': {
      advancingLevels: [1, 3, 5, 7, 9],
      disciplines: ['Desert Wind', 'Devoted Spirit'],
    },
    'Master of Nine': {
      advancingLevels: [1, 2, 3, 4, 5],
      disciplines: [],  // all 9 disciplines
    },
  };

  // ----------------------------------------------------------------------
  // DB-backed metadata accessors
  //
  // Spellcasting type, caster style, and advancement spec all live on
  // the class/prc entry's `data` blob in the DB (merged at build time
  // by `_class_metadata.py`). These accessors prefer DB data and fall
  // back to the hand-coded maps above for classes that don't have the
  // merged fields yet (defensive — supports loading older DB blobs).
  // ----------------------------------------------------------------------
  const _dbMetaCache = new Map();  // className → { classType, style, advancement }
  let _dbMetaLoaded = false;

  // Normalize a free-form ability name from the DB ("Charisma", "Cha",
  // "CHA") into the 3-letter code consumed by SPELLCASTING_ABILITY users.
  const _ABILITY_TO_CODE = {
    'strength': 'STR', 'str': 'STR',
    'dexterity': 'DEX', 'dex': 'DEX',
    'constitution': 'CON', 'con': 'CON',
    'intelligence': 'INT', 'int': 'INT',
    'wisdom': 'WIS', 'wis': 'WIS',
    'charisma': 'CHA', 'cha': 'CHA',
  };
  function _normalizeAbility(v) {
    if (!v) return '';
    // Array-form (Savant: ["Intelligence", "Wisdom"] — dual-list
    // caster). Return the first normalized code so the existing
    // single-ability consumers (caster panel ability dropdown) get a
    // sensible default. Dual-list-aware consumers can read
    // spellcasting.key_ability_per_list off the DB row directly.
    if (Array.isArray(v)) {
      for (const x of v) {
        const k = String(x).trim().toLowerCase();
        if (_ABILITY_TO_CODE[k]) return _ABILITY_TO_CODE[k];
      }
      return '';
    }
    const k = String(v).trim().toLowerCase();
    return _ABILITY_TO_CODE[k] || '';
  }

  function loadDbMetadata() {
    if (_dbMetaLoaded) return;
    if (!window.DB || !DB.isLoaded()) return; // try again later
    _dbMetaLoaded = true;
    // Pull EVERY class/prc row so we get key_ability / class_skills
    // even for non-casters (Fighter has class_skills too). Filtering
    // is per-field below.
    const rows = DB.query(
      "SELECT name, type AS entry_type, " +
      "json_extract(data, '$.spellcasting.class_type')           AS class_type, " +
      "json_extract(data, '$.spellcasting.style')                 AS style, " +
      "json_extract(data, '$.spellcasting.key_ability')           AS key_ability, " +
      "json_extract(data, '$.spellcasting.bonus_spell_ability')   AS bonus_spell_ability, " +
      "json_extract(data, '$.spellcasting.no_save_dc')            AS no_save_dc, " +
      "json_extract(data, '$.caster_level_rule')                 AS caster_level_rule, " +
      "json_extract(data, '$.class_skills')                       AS class_skills, " +
      "json_extract(data, '$.advancement')                        AS advancement, " +
      "json_extract(data, '$.maneuver_advancement')               AS maneuver_advancement, " +
      "json_extract(data, '$.invocation_advancement')             AS invocation_advancement, " +
      "json_extract(data, '$.mystery_advancement')                AS mystery_advancement, " +
      "json_extract(data, '$.meldshaping_advancement')            AS meldshaping_advancement, " +
      "json_extract(data, '$.meldshaper_level_rule')              AS meldshaper_level_rule " +
      "FROM entry WHERE type IN ('class','prc')"
    );
    // Base classes advance no one BY DEFAULT (the advancement pillars are a
    // PrC concept). EXCEPTION: the UA caster-race racial paragons genuinely
    // advance the character's existing spellcasting at their 2nd/3rd levels
    // ("gains new spells per day as if she had also gained a level in [her
    // spellcasting class]", UA — book-verified 2026-06-27). Honor THEIR spell
    // pillar; everything else mis-tagged onto a base class still gets dropped.
    const BASE_CLASS_SPELL_ADVANCERS = new Set([
      'Drow Paragon', 'Elf Paragon', 'Gnome Paragon',
      'Half-Elf Paragon', 'Human Paragon',
    ]);
    for (const r of rows) {
      let ct = r.class_type;
      // class_type may be JSON-encoded (array shape: '["arcane","divine"]')
      if (typeof ct === 'string' && ct[0] === '[') {
        try { ct = JSON.parse(ct); } catch (e) { /* keep string */ }
      }
      let adv = null;
      if (r.advancement) {
        try { adv = JSON.parse(r.advancement); } catch (e) { adv = null; }
        if (adv) {
          // Normalize Python snake_case → JS camelCase for picker
          // consumers that already use camelCase.
          adv = {
            types: adv.types,
            advancesAllLevels: !!adv.advances_all_levels,
            nonAdvancingLevels: adv.non_advancing_levels,
            // { type: [PrC levels that do NOT advance that type] }, for a PrC
            // whose tracks advance on DIFFERENT levels (Dragon #313's Mind
            // Mage: arcane skips 2 and 4, psionic skips 1 and 3). Absent on
            // every other spec. See detectSpellAdvancement.
            nonAdvancingLevelsByType: adv.non_advancing_levels_by_type,
            autoAdvanceLowerLevels: adv.auto_advance_lower_levels,
            perLevelChoice: !!adv.per_level_choice,
            requiresStyles: adv.requires_styles,
            allowsMultiAdvance: !!adv.allows_multi_advance,
            // 'one' = the listed types are ALTERNATIVES for a single track,
            // not one track each. Absent on every dual-track spec.
            choice: adv.choice,
          };
        }
      }
      let skills = null;
      if (r.class_skills) {
        try { skills = JSON.parse(r.class_skills); } catch (e) { skills = null; }
      }
      let madv = null;
      if (r.maneuver_advancement) {
        try { madv = JSON.parse(r.maneuver_advancement); } catch (e) { madv = null; }
        if (madv) {
          // Normalize Python snake_case → JS camelCase to match the
          // hand-coded fallback shape.
          madv = {
            advancingLevels: madv.advancing_levels || [],
            disciplines: madv.disciplines || [],
          };
        }
      }
      let iadv = null;
      if (r.invocation_advancement) {
        try { iadv = JSON.parse(r.invocation_advancement); } catch (e) { iadv = null; }
        if (iadv) {
          iadv = { advancingLevels: iadv.advancing_levels || [] };
        }
      }
      let mystadv = null;
      if (r.mystery_advancement) {
        try { mystadv = JSON.parse(r.mystery_advancement); } catch (e) { mystadv = null; }
        if (mystadv) {
          mystadv = { advancingLevels: mystadv.advancing_levels || [] };
        }
      }
      let meldadv = null;
      if (r.meldshaping_advancement) {
        try { meldadv = JSON.parse(r.meldshaping_advancement); } catch (e) { meldadv = null; }
        if (meldadv) {
          meldadv = { advancingLevels: meldadv.advancing_levels || [] };
        }
      }
      // A meldshaper-LEVEL-only rule (Necrocarnate), in caster_level_rule's
      // shape ({mode, counts, scope, text}). Read only by meldshaperLevelOf.
      let mlRule = null;
      if (r.meldshaper_level_rule) {
        try { mlRule = JSON.parse(r.meldshaper_level_rule); } catch (e) { mlRule = null; }
      }
      // Base-class guard. The four advancement pillars (spell / maneuver /
      // invocation / mystery) each describe a PRESTIGE class advancing some
      // base class's progression — they are PrC-only by definition; a base
      // class advances no one. Drop any pillar that got mis-tagged onto a
      // base class so the "advancer" invariant holds regardless of DB data
      // quality. (The DB metadata generator stapled an arcane `advancement`
      // block onto the Dragonfire Adept / Prestige Bard / Prestige Paladin
      // BASE classes, which made the picker warn "no arcane class to
      // advance" the moment one was selected.)
      if (r.entry_type === 'class') {
        madv = iadv = mystadv = meldadv = mlRule = null;   // base classes never advance these
        if (!BASE_CLASS_SPELL_ADVANCERS.has(r.name)) adv = null;  // ...nor spells, except the allowlist
      }
      _dbMetaCache.set(r.name, {
        classType: ct,
        style: r.style,
        advancement: adv,
        maneuverAdvancement: madv,
        invocationAdvancement: iadv,
        mysteryAdvancement: mystadv,
        meldshapingAdvancement: meldadv,
        meldshaperLevelRule: mlRule,
        // Cross-class caster-level formula (six PrCs). Parsed here so the
        // panel reads a rule instead of the picker carrying its own table.
        casterLevelRule: (() => {
          try { return r.caster_level_rule ? JSON.parse(r.caster_level_rule) : null; }
          catch (e) { return null; }
        })(),
        keyAbility: _normalizeAbility(r.key_ability),
        // Optional override — only set for Favored Soul / Spirit
        // Shaman style classes. Null when bonus spells use the same
        // ability as DCs (the common case).
        bonusSpellAbility: _normalizeAbility(r.bonus_spell_ability),
        // True for classes whose "spells" never allow saves (Artificer
        // infusions). sql.js returns 1/0 for booleans, normalize.
        noSaveDc: !!r.no_save_dc,
        classSkills: Array.isArray(skills) ? skills : null,
      });
    }
  }

  // Public accessors: prefer DB metadata, fall back to hand-coded maps.
  function getClassType(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.classType != null) return m.classType;
    return _FALLBACK_SPELLCASTING_TYPE[className] ?? null;
  }
  function getCasterStyle(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.style != null) return m.style;
    return _FALLBACK_CASTER_STYLE[className] ?? null;
  }
  function getCasterLevelRule(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    return (m && m.casterLevelRule) || null;
  }
  function getAdvancementSpec(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.advancement) return m.advancement;
    return _FALLBACK_HARDCODED_ADVANCERS[className] ?? null;
  }
  function getManeuverAdvancementSpec(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.maneuverAdvancement) return m.maneuverAdvancement;
    return _FALLBACK_MANEUVER_ADVANCERS[className] ?? null;
  }
  function getInvocationAdvancementSpec(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.invocationAdvancement) return m.invocationAdvancement;
    return _FALLBACK_INVOCATION_ADVANCERS[className] ?? null;
  }
  function getMysteryAdvancementSpec(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.mysteryAdvancement) return m.mysteryAdvancement;
    return _FALLBACK_MYSTERY_ADVANCERS[className] ?? null;
  }
  function getMeldshapingAdvancementSpec(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.meldshapingAdvancement) return m.meldshapingAdvancement;
    return _FALLBACK_MELDSHAPING_ADVANCERS[className] ?? null;
  }
  // No fallback map, like getCasterLevelRule: an older blob without the rule
  // under-counts Necrocarnate's meldshaper level, which is the safe direction.
  function getMeldshaperLevelRule(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    return (m && m.meldshaperLevelRule) || null;
  }
  // True for classes whose "spells" never allow saving throws
  // (Artificer infusions are the canonical case). Consumers should
  // hide / mute the DC column on the spell-tab panel.
  function getNoSaveDc(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.noSaveDc) return true;
    return false;
  }
  function getKeyAbility(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.keyAbility) return m.keyAbility;
    return SPELLCASTING_ABILITY[className] ?? '';
  }
  // Optional override for classes that use a different ability for
  // bonus spells per day than for save DCs. Returns null for the
  // common case where bonus spells use the same ability as DCs.
  function getBonusSpellAbility(className) {
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.bonusSpellAbility) return m.bonusSpellAbility;
    return null;
  }
  function getClassSkills(className) {
    // A custom class's own list (custom-class.js), whatever its case. First, so a DB
    // that later gains the name does not hand its list to the custom row.
    const custom = customDefinition(className);
    if (custom) return Array.isArray(custom.classSkills) ? custom.classSkills : [];
    loadDbMetadata();
    const m = _dbMetaCache.get(className);
    if (m && m.classSkills) return m.classSkills;
    return CLASS_SKILLS[className] ?? null;
  }

  function babAt(prog, lvl) {
    if (lvl <= 0) return 0;
    const p = (prog || '').toLowerCase();
    if (p.startsWith('good') || p === 'full' || p === 'high') return lvl;
    if (p.startsWith('ave') || p.startsWith('avg') || p.startsWith('mid') ||
        p === 'three-quarters' || p === '3/4') {
      return Math.floor(lvl * 3 / 4);
    }
    if (p.startsWith('poor') || p === 'half' || p === '1/2') return Math.floor(lvl / 2);
    return 0;
  }

  function saveAt(prog, lvl) {
    if (lvl <= 0) return 0;
    const p = (prog || '').toLowerCase();
    if (p.startsWith('good') || p === 'high') return 2 + Math.floor(lvl / 2);
    if (p.startsWith('poor') || p === 'low') return Math.floor(lvl / 3);
    return 0;
  }

  function init() {
    const classInput = document.getElementById('class-lookup');
    const levelInput = document.getElementById('class-lookup-level');
    const applyBtn   = document.getElementById('class-lookup-apply');
    const infoPanel  = document.getElementById('class-info');
    if (!classInput || !levelInput || !applyBtn || !infoPanel) {
      console.warn('[class-picker] picker UI elements not found');
      return;
    }

    // Class-granted attack rows (eldritch blast). Driven off the same
    // `classes-changed` event both applyClass and removeClass dispatch, so
    // the row appears, re-scales on level-up, and disappears with the class
    // through one path. Registered once.
    document.addEventListener('classes-changed', syncClassGrantedAttacks);

    // 1. datalist for autocomplete
    let datalist = document.getElementById('class-options');
    if (!datalist) {
      datalist = document.createElement('datalist');
      datalist.id = 'class-options';
      classInput.setAttribute('list', 'class-options');
      classInput.setAttribute('autocomplete', 'off');
      classInput.parentElement.appendChild(datalist);
    }

    // 2. Populate options. Prefer 3.5 versions; ties broken by newest
    // publication date so e.g. Player's Handbook II Bard wins over
    // 3.0 reprints when both exist under the same display name.
    function rebuildClassIndex() {
      const rows = DB.query(
        "SELECT e.id AS class_id, e.name AS class, e.type AS entry_type, "
        + "e.version, e.source, "
        + "json_extract(e.data, '$.bab_progression')  AS bab_progression, "
        + "json_extract(e.data, '$.fort_progression') AS fort_progression, "
        + "json_extract(e.data, '$.ref_progression')  AS ref_progression, "
        + "json_extract(e.data, '$.will_progression') AS will_progression, "
        + "json_extract(e.data, '$.table_caption')    AS table_caption, "
        + "json_extract(e.data, '$.variant_of')       AS variant_of "
        + "FROM entry e "
        + "LEFT JOIN book b ON b.name = e.source "
        + "WHERE e.type IN ('class', 'prc') "
        + "ORDER BY e.name, "
        + "         CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
        + "         b.publication_date DESC"
      );
      classIndex = new Map();
      for (const r of rows) {
        // r.class is the entry name (aliased above) and r.entry_type is
        // either 'class' or 'prc'. Pass both so allowsEntry's
        // counterpart match keys correctly per entry type.
        if (window.BookFilter && !window.BookFilter.allowsEntry(
          { source: r.source, version: r.version, name: r.class,
            type: r.entry_type })) continue;
        const key = (r.class || '').toLowerCase();
        if (!classIndex.has(key)) classIndex.set(key, []);
        classIndex.get(key).push(r);
      }
      datalist.innerHTML = '';
      // Build datalist (deduped by class name; only show 3.5 entry if present).
      for (const [key, list] of classIndex) {
        const r = list[0];
        const opt = document.createElement('option');
        opt.value = r.class;
        datalist.appendChild(opt);
      }
      console.log(`[class-picker] ${classIndex.size} classes available`);
    }
    rebuildClassIndex();
    document.addEventListener('book-filter-changed', rebuildClassIndex);

    // 3. Live preview as user types/changes inputs.
    const refresh = () => updatePreview(infoPanel, classInput.value, levelInput.value);
    classInput.addEventListener('input', refresh);
    levelInput.addEventListener('input', refresh);
    // Re-render when class customizations change so the strike-through
    // preview reflects added/removed ACFs without a page reload, and
    // re-render the chip list so the per-chip tag badges refresh too.
    document.addEventListener('class-customizations-changed', () => {
      refresh();
      renderClassList();
      // An applied variant can change the NUMBERS too, not just which
      // features are struck through — base saves, BAB, and the class-skill
      // list (report rmsrsfz51-2grp and its family).
      //
      // Without this the override was computed correctly and displayed
      // nowhere: aggregateTotals already returned the Savage Bard's fort 6 /
      // ref 2 while #fort-base still read the standard bard's 2 / 6, because
      // the base-save fields are only written when a class is applied or
      // removed. Adding a variant is neither.
      try { applyAggregatesToSheet(); } catch (e) { /* never break on a variant */ }
      try {
        // RE-DERIVE, don't top up. applyClassSkills only ever ADDS a source,
        // so on its own it cannot express either half of a variant's delta:
        // a skill the variant REMOVES was already ticked when the class was
        // applied, and a skill it ADDS would survive removing the variant.
        // Stripping the class first makes the list a pure function of
        // (class + currently-applied variants), so it is correct in both
        // directions and after any number of toggles.
        //
        // Safe because removeClassSkills only touches boxes this class
        // sourced — a hand-ticked skill has no `classSkillSources` and a
        // pinned one is explicitly preserved.
        for (const e of classPool()) {
          if (!e.className) continue;
          removeClassSkills(e.className);
          applyClassSkills(e.className);
        }
        reconcileCurrentClassSkills();
      } catch (e) { /* likewise */ }
      if (typeof window.recalcAll === 'function') {
        try { window.recalcAll(); } catch (e) { /* likewise */ }
      }
    });

    // Bloodline-changed: the bloodline contributes a level segment to the
    // Class & Level box (e.g. "… / Fireclaw Bloodline 1"). Rebuild the
    // aggregate so that segment refreshes when the bloodline selection or
    // its slot count changes. Only when classes are picked (the box is
    // ours to rebuild — a manual-entry char-class is left to the user).
    document.addEventListener('bloodline-changed', () => {
      if (pickedClasses.length) applyAggregatesToSheet();
    });

    // Build-timeline-changed: the "current class" is the last class in the
    // timeline, so re-point the class-skill checkboxes + prior markers when
    // the timeline's class order changes (add/remove level, change a level's
    // class). See reconcileCurrentClassSkills.
    document.addEventListener('build-timeline-changed',
      reconcileCurrentClassSkills);

    // A hand-added panel's Casting Type decides which advancers may pick it
    // (handAddedPanelTypes), so a change re-runs the targets and the choosers.
    document.addEventListener('change', (ev) => {
      if (!(ev.target instanceof Element) || !ev.target.matches('.sc-casting-type')) return;
      refreshAllSpellTabs();
      renderClassList();
    });

    // 4. Apply button writes calculated values into the sheet.
    applyBtn.addEventListener('click', () => {
      applyToSheet(classInput.value, levelInput.value, infoPanel);
    });

    // 5. Hook into Character save/load for multiclass state persistence.
    // (Already installed at module load — see bottom of file. Calling
    // again is safe — installPersistenceHooks early-returns when the
    // hook is already in place.)
    installPersistenceHooks();

    // 6. Render the chip-list area now so the UA-fractional toggle is
    // visible even before any class is applied.
    renderClassList();
  }

  // ============================================================
  // Multiclass state
  //
  // pickedClasses is the source of truth for the aggregated BAB/saves
  // computation. Each entry carries everything needed to recompute
  // without re-querying the DB. The classInfo (chip list) UI is rendered
  // from this array; char-class textarea is rebuilt from it on every
  // change. Manual edits to BAB / saves / char-class survive (they're
  // not pushed back into pickedClasses), but get overwritten on the
  // next Apply or Remove.
  // ============================================================

  let pickedClasses = [];
  // false = "consolidated" model (PHB RAW summation but applied to grouped
  // progressions, so the +2 good-save base only counts once per save type
  // — no multiclass exploit). true = UA p.73 fractional bonuses.
  let useFractional = false;
  // Gestalt (UA p.72-73): a character carries TWO parallel class tracks
  // ("sides"). pickedClasses is Side A — every existing single-stack code
  // path is unchanged. pickedClassesB is Side B, empty (and inert) unless
  // gestalt mode is on. When `gestalt` is false the sheet behaves
  // byte-identically to the single-stack model.
  let pickedClassesB = [];
  let gestalt = false;
  // Which side the picker's Apply targets while gestalt is on ('A' | 'B').
  // Ignored when gestalt is off (everything is Side A).
  let activeSide = 'A';
  function sideArray(side) {
    return side === 'B' ? pickedClassesB : pickedClasses;
  }

  // ── Dormant classes (report r-ss-recall-cf; Ryan's ruling 2026-12-18) ──
  // A class entry can be DORMANT: its levels stay on the sheet, and none of them count,
  // not toward character level (ECL), BAB, base saves, Hit Dice (the Build Timeline's
  // levels, and so its hit points), skills, or class features. Savage Species' freed spawn
  // is the rule that needs it (Emancipated Spawn, savage_species_playing_monstrous_
  // characters.txt L7922-8024): the spawn keeps its former class levels and gets them back
  // in two steps.
  //   Recall Class Features (2nd, L7975-7990): "can use all the class features of one
  //     former class, as a character of that former class's level". That is `recalled`:
  //     the class's features are live again, at its own level, and its levels still count
  //     for nothing else.
  //   Rediscovery (3rd, L7991-8010): "regains her former base attack bonus, base saving
  //     throw bonuses ..., hit points, and all other class benefits". That is the class
  //     no longer dormant, and the ECL then counts its levels (Yvine, 5 + 3 + 10 = 18).
  // The model is general: any class entry can be dormant, and nothing here names the
  // prestige class. A creature's Hit Dice cannot (no control is offered, and a racial-HD
  // stub never loads with the flag).
  //
  // Two flags on the entry, each saved on its stub only when set, so a save without them
  // loads and computes exactly as it did:
  //   dormant    the class's levels count for nothing
  //   recalled   (only with dormant) its class features are live, at its own level
  // Which readers see which entries:
  //   NUMBERS    classSpansOf, aggregateTotals, gestaltTotals, expandTrack,
  //              totalCharacterLevel, racialClassStandingOf, getState / getStateB (and so
  //              the Build Timeline and its hit points): never a dormant class.
  //   FEATURES   classPool, entryPool, featureClasses, getClassLevel, getClasses: a dormant
  //              class only when recalled.
  //   HELD       the chips, the save, removeClass, and anything a dormant class OWNS: its
  //              Spells sub-tab (never mistaken for a hand-added panel), its Special
  //              Abilities rows, an advancer's choice of it as a target. Sleeping a class
  //              removes nothing the player made; waking it brings its features back where
  //              they stood (setClassDormant).
  // Both helpers hand back the array itself when no entry is dormant, so a character
  // without one runs exactly the code it ran before.
  function countedEntries(arr) {
    const a = arr || [];
    return a.some(e => e && e.dormant) ? a.filter(e => !(e && e.dormant)) : a;
  }
  function featureEntries(arr) {
    const a = arr || [];
    return a.some(e => e && e.dormant && !e.recalled)
      ? a.filter(e => !(e && e.dormant && !e.recalled)) : a;
  }
  // The entries that are asleep with their features off, both sides: what owns a panel or
  // an advancer's choice without being in classPool.
  function dormantHeld() {
    return pickedClasses.concat(pickedClassesB).filter(e => e && e.dormant && !e.recalled);
  }
  // Advancement is TRACK-AGNOSTIC in gestalt (UA): an advancer on either side
  // can advance a caster on either side, and class progression sums across
  // both tracks for these purposes. So the entire advancement / spell-refresh
  // subsystem reads classPool() — the UNION of both sides — instead of
  // pickedClasses directly. When gestalt is OFF this returns exactly
  // pickedClasses, so the single-stack path is provably unchanged (every
  // existing advancement test must still pass).
  //
  // ── A class on BOTH sides is ONE class (report rmwsaye6v-il8h, 2026-11-23) ──
  // "Each time he gains a new level, he chooses two classes" (UA, gestalt), and nothing
  // stops the same class being one of the two at different levels: Wizard on Side A at
  // character levels 1-3 and on Side B at 4-6 is a 6th-level wizard, whose 4th-6th
  // wizard levels came on Side B. The same class on both sides at the SAME character
  // level would be two wizard levels per character level; that is warned about
  // (gestaltOverlaps), not blocked.
  //
  // So classPool() is the CLASSES, one member per class, and a member's `.level` is its
  // CLASS level. A class held on one side is its entry, untouched. A class held on both
  // is a view of its Side A entry (classView) whose `.level` is the two entries' total,
  // and whose every other property, read or written, is the Side A entry's: the advancer
  // targets and slots, a caster-level ruling, the recorded monster-class extensions. The
  // Side B entry holds only its levels. Everything that reads classPool() — spell panels,
  // advancement, class features, initiator / invocation / mystery levels — sees the
  // class level with no change of its own.
  //
  // What counts per CHARACTER level (BAB, saves, Hit Dice, the save file, the chips)
  // reads the sides themselves, with classSpansOf saying which class levels each entry
  // holds.
  // A dormant class is not in the pool unless its features are recalled, and a recalled
  // one is at its own level (it holds no character levels, so it has no span).
  function classPool() {
    if (!gestalt) return featureEntries(pickedClasses);
    const spans = classSpansOf(pickedClasses, pickedClassesB);
    const out = [];
    for (const e of featureEntries(pickedClasses).concat(featureEntries(pickedClassesB))) {
      const s = spans.get(e);
      if (!s || s.count < 2) out.push(e);
      else if (s.primary === e) out.push(classView(e));
    }
    return out;
  }
  // Every ENTRY on the live sides: what a per-entry walk (an unresolved row, a recorded
  // monster extension) needs. classPool() is the classes.
  function entryPool() {
    return gestalt ? featureEntries(pickedClasses).concat(featureEntries(pickedClassesB))
      : featureEntries(pickedClasses);
  }

  function classKeyOf(e) {
    return String((e && e.className) || '').trim().toLowerCase();
  }

  // Which class levels each entry holds. Each side's entries are contiguous blocks of
  // character levels in array order (expandTrack walks them the same way); a class's
  // blocks on both sides, taken in character-level order, are its class levels in turn.
  // Returns Map<entry, { from, to, total, count, primary, side, start, end }>:
  //   from..to     the class levels this entry holds (1..level for a class on one side)
  //   total        the class level, all its entries together
  //   count        how many entries the class has (2 when it is on both sides)
  //   primary      the entry that speaks for the class: Side A's when it has one, so it
  //                does not change when a level change reorders the blocks
  //   start..end   the character levels the entry occupies on its side
  // A row with no class name never merges with another. Pure over the arrays it is
  // given, so the replayed history in feat-prereqs and the suite's synthetic sides get
  // the same answer as the sheet.
  function classSpansOf(sideA, sideB) {
    const spans = new Map();
    const groups = new Map();
    // A dormant entry holds no character levels and no class levels: it has no span, and
    // the entries after it on its side start where it would have.
    for (const [side, arr] of [['A', countedEntries(sideA)], ['B', countedEntries(sideB)]]) {
      let at = 1;
      for (const e of arr) {
        if (!e) continue;
        const n = Math.max(0, Number(e.level) || 0);
        const key = classKeyOf(e) || e;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ e, side, n, start: at, end: at + n - 1 });
        at += n;
      }
    }
    for (const blocks of groups.values()) {
      const primary = blocks[0].e;   // Side A's blocks were pushed first
      const ordered = blocks.slice().sort((x, y) =>
        x.start - y.start || (x.side === y.side ? 0 : (x.side === 'A' ? -1 : 1)));
      const total = ordered.reduce((s, b) => s + b.n, 0);
      let before = 0;
      for (const b of ordered) {
        spans.set(b.e, { from: before + 1, to: before + b.n, total, count: blocks.length,
                         primary, side: b.side, start: b.start, end: b.end });
        before += b.n;
      }
    }
    return spans;
  }
  function currentSpans() {
    return classSpansOf(pickedClasses, gestalt ? pickedClassesB : []);
  }
  // The class level of the class this entry belongs to: its own level unless the class
  // is on both gestalt sides.
  function classLevelOf(entry) {
    const s = currentSpans().get(entry);
    return s ? s.total : (Number(entry && entry.level) || 0);
  }
  // A class on both sides, as classPool() hands it out: the Side A entry with `level`
  // read as the class level. A Proxy rather than a copy, so a write (an advancer's
  // target, a slot allocation, a caster-level ruling) lands on the entry that is saved.
  // One view per entry, so a member compares equal to itself across calls.
  const _classViews = new WeakMap();
  function classView(entry) {
    let v = _classViews.get(entry);
    if (!v) {
      v = new Proxy(entry, {
        get: (t, k) => (k === 'level' ? classLevelOf(t) : t[k]),
      });
      _classViews.set(entry, v);
    }
    return v;
  }
  // The classPool() member an entry belongs to (its class's view when the class is on
  // both sides), or the entry itself when it is not in the pool.
  function poolMember(entry) {
    if (!entry) return entry;
    const k = classKeyOf(entry);
    return classPool().find(e => e === entry || (k && classKeyOf(e) === k)) || entry;
  }
  // One row per class, at its class level, for the class-FEATURE readers (bonus feats,
  // feature bonuses, fast movement, soulmeld capacity, the level-stacking feats). These
  // have always read Side B whether or not gestalt is on, and still do; with gestalt on
  // a class on both sides is one row (classPool), and with it off the two arrays are not
  // merged and the higher level wins, as before.
  function featureClasses() {
    const byName = new Map();
    for (const e of classPool().concat(gestalt ? [] : featureEntries(pickedClassesB))) {
      // A custom class has no class features: these readers key on the name, and a
      // DB that later gains it must not give the custom row its features.
      if (!e || !e.className || e.custom) continue;
      const k = classKeyOf(e);
      const prev = byName.get(k);
      if (!prev || (Number(e.level) || 0) > (Number(prev.level) || 0)) byName.set(k, e);
    }
    return [...byName.values()];
  }

  // Names of the classes that have an entry on each side, gestalt on or off: what
  // switching gestalt changes the class level of.
  // A dormant entry holds no class levels, so it is on neither side here.
  function classesOnBothSides() {
    const b = new Set(countedEntries(pickedClassesB).map(classKeyOf).filter(Boolean));
    return countedEntries(pickedClasses).filter(e => !e.racialHD && b.has(classKeyOf(e)))
      .map(e => e.className);
  }

  // The same class, or two versions of one class (variant_of), on both sides at the
  // same character level. UA allows neither: two classes per level, never two versions
  // of the same class. A warning, never a block: which one the player meant is theirs
  // to say. Returns [{ a, b, from, to, variant }] in character levels.
  function gestaltOverlaps(sideA = pickedClasses, sideB = pickedClassesB) {
    const blocks = (arr) => {
      let at = 1;
      const out = [];
      // A dormant entry occupies no character levels.
      for (const e of countedEntries(arr)) {
        const n = Math.max(0, Number(e && e.level) || 0);
        if (n && e && !e.racialHD) out.push({ e, start: at, end: at + n - 1 });
        at += n;
      }
      return out;
    };
    const eq = (x, y) => !!x && !!y && String(x).toLowerCase() === String(y).toLowerCase();
    const found = [];
    for (const x of blocks(sideA)) {
      for (const y of blocks(sideB)) {
        const from = Math.max(x.start, y.start), to = Math.min(x.end, y.end);
        if (from > to) continue;
        const same = !!classKeyOf(x.e) && classKeyOf(x.e) === classKeyOf(y.e);
        let variant = false;
        if (!same) {
          const bx = variantBaseOf(x.e.className), by = variantBaseOf(y.e.className);
          variant = eq(bx, y.e.className) || eq(by, x.e.className) || (!!bx && eq(bx, by));
        }
        if (same || variant) {
          found.push({ a: x.e.className, b: y.e.className, from, to, variant });
        }
      }
    }
    return found;
  }

  // What a chip and the Class & Level box call an entry: "Wizard 3", and for a class on
  // both sides the class levels it holds as well, "Wizard 3 (4–6)".
  function entryLabel(e, spans) {
    const s = spans && spans.get(e);
    const base = `${e.className} ${e.level}`;
    if (!s || s.count < 2 || s.to < s.from) return base;
    return `${base} (${s.from === s.to ? ordinal(s.from) : `${s.from}–${s.to}`})`;
  }
  function ordinal(n) {
    const v = n % 100;
    const suf = (v >= 11 && v <= 13) ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    return `${n}${suf}`;
  }
  // Total CHARACTER level. Gestalt sides are PARALLEL, not additive, so the
  // character level is max(ΣA, ΣB), NOT their sum. Used by the initiator-level
  // "+1/2 of your other levels" math, which would over-count if it summed both
  // tracks. Non-gestalt is the simple sum (unchanged).
  //
  // A level that grants no Hit Die does not count (see levelsWithoutHitDice), which is
  // what character level means: Savage Species p.5 has "Use character level for all game
  // functions" except experience and starting wealth, which use the #char-level box.
  function totalCharacterLevel() {
    // A dormant class's levels are not character levels.
    const sum = (arr) => countedEntries(arr).reduce((s, e) => s + (e.level || 0), 0);
    const total = gestalt
      ? Math.max(sum(pickedClasses), sum(pickedClassesB))
      : sum(pickedClasses);
    return total - levelsWithoutHitDice();
  }

  // How many character levels grant no Hit Die on any track: a monster class's dead
  // levels (Mind Flayer 15 has 7) and a racial class's, unless the other gestalt side
  // grants one at that level. Zero for every ordinary class. Monster classes "should only
  // contribute BAB (and max skill level, for that matter) at the level they get RHD"
  // (Ryan, report rmtk6jub4-ftbz). Subtracted rather than summed so a typed #char-level
  // still counts everywhere it did.
  function levelsWithoutHitDice(sideA = pickedClasses, sideB = gestalt ? pickedClassesB : []) {
    const spans = classSpansOf(sideA, sideB);
    const a = expandTrack(sideA, spans), b = expandTrack(sideB, spans);
    const dead = (cat) => !cat || !('bab' in cat);
    let n = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (dead(a[i]) && dead(b[i])) n++;
    }
    return n;
  }

  // How many of the levels #char-level counts grant no Hit Die: what the max-ranks cap
  // subtracts from that box. The dead levels, less those a racial class's fold already
  // took out of it: Drow Racial 6 / Wizard 4 is 6th level with 4 Hit Dice, so 2, not 6
  // (the 6 dead racial levels minus the 4 wizard levels folded into them).
  function levelsBeyondHitDice() {
    const totals = gestalt ? gestaltTotals(pickedClasses, pickedClassesB)
      : aggregateTotals(pickedClasses);
    return Math.max(0, totals.lvl - totalCharacterLevel());
  }

  // Does this class's Nth level grant a Hit Die? Always, unless it is a monster class or
  // a racial class whose table says otherwise. Unknown classes count as yes.
  function grantsHitDie(className, classLevel) {
    const k = String(className || '').toLowerCase();
    const entry = classPool().find(e => String(e.className || '').toLowerCase() === k);
    const pool = monsterPool(entry);
    return !pool || !!pool.at(classLevel).gained;
  }
  // Public-API setters (referenced by name from window.ClassPicker so the
  // export object stays a flat brace-free literal).
  function apiSetGestalt(on) {
    gestalt = !!on;
    // Always start on Side A when the gestalt state changes — activeSide is
    // transient UI state and must not leak across characters or toggles
    // (a stale 'B' would silently route the next character's first class to
    // Side B).
    activeSide = 'A';
    afterGestaltToggle();
  }
  // Switching gestalt moves the class level of every class held on both sides (Side B
  // stops counting, or starts again), so those classes are brought to their new level
  // the way a level change would bring them. A class on one side only is untouched.
  function afterGestaltToggle() {
    syncClassStamps();
    syncSplitMonsterExtensions();
    applyAggregatesToSheet();
    const both = classesOnBothSides();
    if (both.length) {
      for (const n of both) resyncClassLevel(n);
      refreshAllSpellTabs();
    }
    renderClassList();
  }
  // ClassPicker.getClasses: one plain row per class at its class level (classPool).
  function apiGetClasses() {
    return classPool().map(e => ({
      className: e.className, classId: e.classId, level: e.level,
      source: e.source, racialHD: !!e.racialHD, custom: !!e.custom,
    }));
  }
  function apiSetActiveSide(s) {
    activeSide = (s === 'B' ? 'B' : 'A');
    renderClassList();
  }

  function findClassEntry(className, arr) {
    const k = String(className).toLowerCase();
    return (arr || pickedClasses).findIndex(e => e.className.toLowerCase() === k);
  }

  // Classify a progression label into "good" | "avg" | "poor" | null.
  function babCategory(prog) {
    const p = (prog || '').toLowerCase();
    if (p.startsWith('good') || p === 'full' || p === 'high') return 'good';
    if (p.startsWith('ave') || p.startsWith('avg') || p.startsWith('mid') ||
        p === 'three-quarters' || p === '3/4') return 'avg';
    if (p.startsWith('poor') || p === 'half' || p === '1/2') return 'poor';
    return null;
  }
  function saveCategory(prog) {
    const p = (prog || '').toLowerCase();
    if (p.startsWith('good') || p === 'high') return 'good';
    if (p.startsWith('poor') || p === 'low')  return 'poor';
    return null;
  }

  // Sum levels by progression category per attribute.
  // An entry's progression WITH any applied alternate-class-feature override
  // layered on. Report rmsrsfz51-2grp: a Savage Bard has good Fortitude and
  // poor Reflex where a standard bard has the reverse (UA: "Base Save Bonuses:
  // A savage bard has good Fortitude and Will saves, but has poor Reflex
  // saves"), and taking the variant changed nothing.
  //
  // ACF application already exists and already persists — class-variants
  // pre-extracts the replaced-feature list, the customization rows round-trip
  // through collectData, and the class-picker strikes through the features an
  // applied variant replaces. What none of it touched was the NUMBERS: no
  // consumer ever asked an ACF about a progression. This is that half.
  //
  // Resolved at READ time rather than written into `e.prog`: baking an override
  // in would make it survive removing the variant, which is the sticky-field
  // failure this file has been bitten by before.
  //
  // A monster class's table replaces its label here, for the same reason.
  function progFor(entry) {
    const pool = monsterPool(entry);
    const base = pool ? pool.prog : (entry.prog || {});
    // A custom class is its own definition: no variant applies to it, even one named
    // for a class it shares a name or a token with.
    if (!entry.className || entry.custom) return base;
    let overrides = null;
    try {
      if (typeof ClassFeatures !== 'undefined' &&
          typeof ClassFeatures.getCustomizations === 'function') {
        const matches = (typeof ClassVariants !== 'undefined' &&
                         typeof ClassVariants.matchesClass === 'function')
          ? ClassVariants.matchesClass
          : (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
        for (const c of ClassFeatures.getCustomizations()) {
          if (!matches(entry.className, c.class)) continue;
          if (c.saveProgressions) {
            overrides = Object.assign({}, overrides, c.saveProgressions);
          }
          // BAB rides the same object: the Cloistered Cleric drops to poor,
          // the Battle Sorcerer takes the cleric's average progression.
          if (c.babProgression) {
            overrides = Object.assign({}, overrides, { bab: c.babProgression });
          }
        }
      }
    } catch (e) { /* a variant must never break the totals */ }
    if (!overrides) return base;
    return Object.assign({}, base, overrides);
  }

  // A monster class pools by its Hit Dice, the way multiclass levels pool (Ryan,
  // 2026-10-31). See DND35.monsterClassPool for why the table can be read that way;
  // this is null for every other class. Mind Flayer 15 therefore enters the pool as
  // 8 average / poor / poor / good, which IS its printed +6/+2/+2/+6, and a Wizard 5
  // beside it gets the good-save +2 once, same as racial Hit Dice (addRacialHD).
  //
  // A row that cannot be trusted to mean this class stays out: an unresolved save
  // row keeps a saved classId, and those renumber on a DB rebuild.
  //
  // A fractional Hit Die does not survive a real class. Savage Species p.6: "the
  // first Hit Die it gains in an actual character class replaces its racial Hit Die
  // or portion thereof", and p.105: monsters under 1 HD "take on that character class
  // entirely". So Grig 4 / Rogue 1 is a Rogue 1. A whole Hit Die stays in the pool:
  // p.13 lets a creature keep it, and the printed pixies with class levels do.
  // Another monster class is not an "actual character class", and a gestalt side
  // only replaces its own track: the other side's classes are not stacked on it.
  const monsterPoolCache = new Map();
  function fractionalDieReplaced(pool, entries) {
    return !!(pool && pool.fractional) &&
      (entries || []).some(o => !o.racialHD && !monsterPool(o));
  }
  function monsterPool(entry) {
    if (!entry || !entry.classId || entry.racialHD || entry._unhydrated) return null;
    if (typeof DND35 === 'undefined' || !DND35.monsterClassPool) return null;
    if (monsterPoolCache.has(entry.classId)) return monsterPoolCache.get(entry.classId);
    const hints = DB.queryOne(
      "SELECT name, json_extract(data, '$.creature_type') AS creatureType, "
      + "json_extract(data, '$.bab_progression') AS babLabel "
      + "FROM entry WHERE id = ?", [entry.classId]);
    // A racial class names its creature, and the race says what kind of Hit Die it is.
    if (hints && !hints.creatureType && /\sracial class$/i.test(hints.name || '')) {
      const race = DB.queryOne(
        "SELECT json_extract(data, '$.racial_hd_type') AS t FROM entry WHERE type = 'race' "
        + "AND name = ? COLLATE NOCASE AND json_extract(data, '$.racial_hd_type') IS NOT NULL "
        + "LIMIT 1", [hints.name.replace(/\s+racial class$/i, '')]);
      if (race) hints.creatureType = race.t;
    }
    const pool = DND35.monsterClassPool(fetchClassTable(entry.classId), hints);
    monsterPoolCache.set(entry.classId, pool);
    return pool;
  }

  // What a class's printed row says beyond its labels, for a class that pools by level.
  // An unresolved row has no table to read, and the label on the row being read is the
  // class's own: an ACF that overrides a progression changes the pool, not the book.
  // `atLevel` is the level the class's own progression reaches, which is lower than its
  // level when some of its levels are epic (epicSplit).
  function ordinaryOffset(entry, atLevel) {
    if (!entry || !entry.classId || entry.racialHD || entry._unhydrated || !entry.prog) return null;
    const level = atLevel == null ? entry.level : atLevel;
    if (!(level >= 1)) return null;
    const row = fetchClassTable(entry.classId)
      .find(r => r && Number(r.level) === Number(level));
    return row ? DND35.printedOffset(row, level, entry.prog) : null;
  }

  // What the printed tables say beyond the formulas: a handful of cells across the DB,
  // listed in test_pickers. Without this they are one off the book, or in Survivor's
  // case a whole progression off. The printed number wins (Ryan, 2026-10-31).
  // `spans` (classSpansOf) places an entry within its class: a gestalt class's Side B
  // entry holding wizard levels 4-6 reads the table from 4th to 6th, so what it adds is
  // the offset at 6th less the offset at 3rd, and the class's entries together add the
  // offset at its class level. Without spans every entry starts at 1st, as before.
  function printedOffsets(entries, epicPerEntry, spans) {
    const off = { bab: 0, fort: 0, ref: 0, will: 0 };
    for (const e of (entries || [])) {
      const pool = monsterPool(e);
      const epicN = (epicPerEntry && epicPerEntry.get(e)) || 0;
      const s = spans && spans.get(e);
      const from = s ? s.from : 1;
      const to = s ? s.to : (e.level || 0);
      const at = (lvl) => (lvl < 1 ? null
        : pool ? pool.at(lvl).offset : ordinaryOffset(e, lvl));
      const hi = pool ? at(to) : at(Math.max(from - 1, to - epicN));
      if (!hi) continue;
      const lo = from > 1 ? at(from - 1) : null;
      off.bab  += hi.bab  - (lo ? lo.bab  : 0);
      off.fort += hi.fort - (lo ? lo.fort : 0);
      off.ref  += hi.ref  - (lo ? lo.ref  : 0);
      off.will += hi.will - (lo ? lo.will : 0);
    }
    return off;
  }

  // ── Epic levels (Epic Level Handbook p.6) ──
  // "Your base save bonus does not increase after your character level reaches 20th",
  // and nor does base attack: each class level after that gives the epic bonus instead,
  // +1 on attacks at every odd level and +1 on saves at every even one
  // (epic_level_handbook L466-485, Table 1-1 L521-531), "regardless of the method by
  // which you achieve 21st level" (L441-443). An epic prestige class is that rule, not
  // a progression of its own: "base save and attack bonus progressions are replaced by
  // epic save and attack bonus progressions" (L2590-2594). The DB labels those classes
  // "epic", which counts nothing in levelGroups (report r-elh-epic-labels, 2026-11-19).
  // Before this, every class ran its own formula past 20th: Fighter 22 was +22 where
  // the book gives +21, and the epic prestige classes' invented "poor" saves gave +1 per
  // 3 levels where the book gives +1 per 2.
  // Racial and monster-class Hit Dice keep their own progression (a great wyrm's base
  // attack is its Hit Dice). Levels count in the order the classes were applied, and
  // only those that grant a Hit Die, as character level does (levelsWithoutHitDice).
  // The epic attack bonus does not add attacks (L483-484): character.js counts
  // iterative attacks without it (epicBonuses).
  const EPIC_AFTER = 20;
  function epicSplit(entries, spans) {
    const perEntry = new Map();
    let pos = 0, attack = 0, save = 0;
    for (const e of (entries || [])) {
      const pool = monsterPool(e);
      const replaced = fractionalDieReplaced(pool, entries);
      const creature = !!(e.racialHD || pool);
      // A monster class's Side B entry holding its levels 4-6 asks the table about 4-6.
      const before = ((spans && spans.get(e)) || { from: 1 }).from - 1;
      let n = 0;
      for (let i = 1; i <= (e.level || 0); i++) {
        if (replaced || (pool && !pool.at(before + i).gained)) continue;
        pos++;
        if (pos > EPIC_AFTER && !creature) {
          n++;
          if (pos % 2) attack++; else save++;
        }
      }
      if (n) perEntry.set(e, n);
    }
    return { perEntry, attack, save };
  }

  // ── Racial classes fold in the standard levels they grant ──
  // "The racial classes described below integrate levels of any standard class with
  // racial levels" (complete_psionic L17716-17718), and the table's Class Level column
  // says how many it has granted so far (L17738-17746). "Effective character level
  // equals the varag's racial level" (monster_manual_iv L18022-18024). So Thri-Kreen
  // Racial 5 / Fighter 2 is a 5th-level character: the fighter levels are the 2 the
  // racial class granted, and #char-level (which XP reads) said 7 (report
  // r-racial-class-levels). Standard levels beyond those granted count as usual.
  // An older DB without the column folds nothing, as before.
  // `spans`: a racial class on both gestalt sides reads its table at the class level its
  // entry reaches (classSpansOf), not at the entry's own count.
  function racialClassStandingOf(track, spans) {
    track = countedEntries(track);   // dormant levels are neither racial nor standard
    const racial = track.find(e => { const p = monsterPool(e); return p && p.racial; });
    if (!racial) return null;
    const table = fetchClassTable(racial.classId);
    const span = spans && spans.get(racial);
    const racialLevel = span ? span.to : racial.level;
    const row = table.find(r => r && Number(r.level) === Number(racialLevel));
    const granted = (row && Number.isInteger(row.class_level)) ? row.class_level : null;
    const standard = track
      .filter(e => e !== racial && !e.racialHD && !monsterPool(e))
      .reduce((n, e) => n + (e.level || 0), 0);
    const srRow = table.find(r => r && /spell resistance/i.test(String(r.special || '')));
    return {
      name: racial.className,
      racialLevel,
      granted,
      standard,
      folded: granted == null ? 0 : Math.min(granted, standard),
      // "class level" in a racial trait ("11 + class level", drow_of_the_underdark
      // L23921-23922): the granted levels, or more once the racial class is done.
      classLevel: granted == null ? null : Math.max(granted, standard),
      spellResistanceAt: srRow ? Number(srRow.level) : null,
    };
  }
  function racialClassStanding() {
    if (gestalt) {
      const spans = currentSpans();
      const a = racialClassStandingOf(pickedClasses, spans);
      const b = racialClassStandingOf(pickedClassesB, spans);
      // The same racial class on both sides is one class: the side that reaches the
      // higher class level speaks for it.
      if (a && b && classKeyOf({ className: a.name }) === classKeyOf({ className: b.name })) {
        return b.racialLevel > a.racialLevel ? b : a;
      }
      return a || b;
    }
    return racialClassStandingOf(pickedClasses);
  }

  // The epic bonuses in the current totals, for the iterative-attack count.
  function epicBonuses() {
    const t = gestalt ? gestaltTotals(pickedClasses, pickedClassesB) : aggregateTotals(pickedClasses);
    return { attack: t.epicAttack || 0, save: t.epicSave || 0 };
  }

  function levelGroups(entries, epicPerEntry, spans) {
    const g = {
      bab:  { good: 0, avg: 0, poor: 0 },
      fort: { good: 0, poor: 0 },
      ref:  { good: 0, poor: 0 },
      will: { good: 0, poor: 0 },
    };
    for (const e of entries) {
      const pool = monsterPool(e);
      // A monster class's entry counts the Hit Dice ITS class levels add: a Side B entry
      // holding levels 4-6 adds the Hit Dice at 6th less those at 3rd.
      const s = spans && spans.get(e);
      const lvl = !pool ? e.level - ((epicPerEntry && epicPerEntry.get(e)) || 0)
        : fractionalDieReplaced(pool, entries) ? 0
        : s ? pool.at(s.to).hd - pool.at(s.from - 1).hd
        : pool.at(e.level).hd;
      const p = progFor(e);
      const bc = babCategory(p.bab);   if (bc) g.bab[bc] += lvl;
      const fc = saveCategory(p.fort); if (fc) g.fort[fc] += lvl;
      const rc = saveCategory(p.ref);  if (rc) g.ref[rc]  += lvl;
      const wc = saveCategory(p.will); if (wc) g.will[wc] += lvl;
    }
    return g;
  }

  // Apply the BAB/save formulas to a level-group structure
  // (`{bab:{good,avg,poor}, fort:{good,poor}, ref, will}`). Shared by the
  // single-stack aggregator AND the gestalt synthesizer so both honor the
  // pooled/fractional toggle identically.
  function totalsFromGroups(g, fractional) {
    let bab = 0, fort = 0, ref = 0, will = 0;
    if (fractional) {
      // UA p.73 fractional: sum fractions per type, then floor once. The
      // "smooth" model.
      bab = Math.floor(g.bab.good + g.bab.avg * 0.75 + g.bab.poor * 0.5);
      const frac = (gg, pp) =>
        Math.floor((gg > 0 ? 2 : 0) + gg * 0.5 + pp / 3);
      fort = frac(g.fort.good, g.fort.poor);
      ref  = frac(g.ref.good,  g.ref.poor);
      will = frac(g.will.good, g.will.poor);
    } else {
      // Pooled-levels model (the common house rule for multiclass
      // saves): sum total levels by progression type, then apply each
      // formula ONCE. Critically, the "+2" flat base bonus on a good
      // save is granted ONCE per save type, not once per class —
      // 7 levels across multiple good-save classes still yields
      // 2 + floor(7/2) = 5, not 14.
      //
      // Strict RAW per-class summation (DMG p.30) would give the +2
      // flat bonus per class with a good save in that type, but in
      // practice that produces save totals that climb unreasonably
      // fast for builds with many same-save classes — so the pooled
      // model is what most tables actually use, and what we render
      // by default. (Use the UA fractional toggle for the
      // smoother-but-strictly-RAW alternative.)
      const babSeg = (n, t) =>
        n <= 0 ? 0 :
        t === 'good' ? n :
        t === 'avg'  ? Math.floor(n * 3 / 4) :
                       Math.floor(n / 2);
      const saveSeg = (n, t) =>
        n <= 0 ? 0 :
        t === 'good' ? 2 + Math.floor(n / 2) : Math.floor(n / 3);
      bab  = babSeg(g.bab.good,  'good') +
             babSeg(g.bab.avg,   'avg')  +
             babSeg(g.bab.poor,  'poor');
      fort = saveSeg(g.fort.good, 'good') + saveSeg(g.fort.poor, 'poor');
      ref  = saveSeg(g.ref.good,  'good') + saveSeg(g.ref.poor,  'poor');
      will = saveSeg(g.will.good, 'good') + saveSeg(g.will.poor, 'poor');
    }
    return { bab, fort, ref, will };
  }

  // `spans` (optional, classSpansOf over both gestalt sides): where each entry sits in
  // its class, for one side's own numbers inside gestaltTotals. Absent, every entry
  // starts at its class's 1st level, which is all a single track can hold.
  function aggregateTotals(entries, spans) {
    entries = countedEntries(entries);   // a dormant class adds nothing (see sideArray)
    let lvl = 0;
    for (const e of entries) lvl += e.level;
    const epic = epicSplit(entries, spans);
    const g = levelGroups(entries, epic.perEntry, spans);
    const t = totalsFromGroups(g, useFractional);
    const o = printedOffsets(entries, epic.perEntry, spans);
    const rc = racialClassStandingOf(entries, spans);
    return { bab: t.bab + o.bab + epic.attack, fort: t.fort + o.fort + epic.save,
             ref: t.ref + o.ref + epic.save, will: t.will + o.will + epic.save,
             lvl: lvl - (rc ? rc.folded : 0),
             epicAttack: epic.attack, epicSave: epic.save };
  }

  // ── Gestalt synthesis (UA p.72-73) ───────────────────────────────────
  // Expand one side's class stack into a per-character-level array of
  // progression CATEGORIES, walking classes as contiguous blocks in array
  // order (the same level distribution build-timeline's reconstructFromTotals
  // uses). A class with no progression in a category yields null for that
  // level — a monster class level that grants no Hit Die is "dead" (Mind Flayer
  // has 8 Hit Dice across 15 levels), and null contributes 0 by construction.
  // `betterCat` ranks none BELOW poor so the per-level max falls through to the
  // live side (max(present, null) = present): UA says to choose the better
  // progression from the two classes, and a dead level has none to offer.
  // `spans` (classSpansOf): which class levels each entry holds. A monster class on both
  // sides grants Hit Dice by its CLASS level, so the Side B entry holding its levels 4-6
  // asks the table about 4-6, not 1-3.
  function expandTrack(entries, spans) {
    const out = [];
    for (const e of countedEntries(entries)) {   // dormant levels are not character levels
      const p = progFor(e);          // ACF save overrides apply on both tracks
      const pool = monsterPool(e);
      const cat = {
        bab:  babCategory(p.bab),
        fort: saveCategory(p.fort),
        ref:  saveCategory(p.ref),
        will: saveCategory(p.will),
        // Racial or monster-class Hit Dice keep their progression past 20th (epicSplit).
        creature: !!(e.racialHD || pool),
      };
      const replaced = fractionalDieReplaced(pool, entries);
      const from = ((spans && spans.get(e)) || { from: 1 }).from;
      const n = e.level || 0;
      for (let i = 0; i < n; i++) {
        out.push(replaced || (pool && !pool.at(from + i).gained) ? {} : cat);
      }
    }
    return out;
  }

  const BAB_RANK  = { good: 3, avg: 2, poor: 1 };
  const SAVE_RANK = { good: 2, poor: 1 };
  function betterCat(a, b, rank) {
    const ra = rank[a] || 0, rb = rank[b] || 0;
    if (ra === 0 && rb === 0) return null;
    return ra >= rb ? a : b;
  }

  // Combine two sides per character level — the better category each level —
  // tally into a level-group structure, then apply the SAME pooled/fractional
  // formula as the single-stack path. Because we tally the synthesized
  // per-level categories and run the pooled formula once, a continuous good
  // save yields a SINGLE +2 base (no GitP "+2 per class" double-dip).
  // lvl = max(ΣA, ΣB) — legal gestalt keeps the sides equal; we don't sum.
  // A class on both sides (Wizard at 1-3 on A, 4-6 on B) changes nothing here for an
  // ordinary class, whose progression is the same at every level: the walk is already
  // per character level. It matters for a monster class, whose Hit Dice fall on given
  // CLASS levels, hence the spans.
  function gestaltTotals(sideA, sideB) {
    sideA = countedEntries(sideA); sideB = countedEntries(sideB);   // see sideArray
    const spans = classSpansOf(sideA, sideB);
    const ea = expandTrack(sideA, spans), eb = expandTrack(sideB, spans);
    const n = Math.max(ea.length, eb.length);
    const g = {
      bab:  { good: 0, avg: 0, poor: 0 },
      fort: { good: 0, poor: 0 },
      ref:  { good: 0, poor: 0 },
      will: { good: 0, poor: 0 },
    };
    // Epic levels are counted per character level (epicSplit): past 20th, a level where
    // either side is a class level gives the epic bonus, once, and no progression.
    let pos = 0, epicAttack = 0, epicSave = 0;
    for (let i = 0; i < n; i++) {
      const a = ea[i] || {}, b = eb[i] || {};
      const liveA = 'bab' in a, liveB = 'bab' in b;
      if (liveA || liveB) pos++;
      if (pos > EPIC_AFTER && ((liveA && !a.creature) || (liveB && !b.creature))) {
        if (pos % 2) epicAttack++; else epicSave++;
        continue;
      }
      const bab  = betterCat(a.bab,  b.bab,  BAB_RANK);  if (bab)  g.bab[bab]++;
      const fort = betterCat(a.fort, b.fort, SAVE_RANK); if (fort) g.fort[fort]++;
      const ref  = betterCat(a.ref,  b.ref,  SAVE_RANK); if (ref)  g.ref[ref]++;
      const will = betterCat(a.will, b.will, SAVE_RANK); if (will) g.will[will]++;
    }
    const t = totalsFromGroups(g, useFractional);
    t.bab += epicAttack; t.fort += epicSave; t.ref += epicSave; t.will += epicSave;
    const epicOf = (side) => epicSplit(side, spans).perEntry;
    if (ea.length && eb.length) {
      // A printed number above the formula is still that side's number, and UA
      // says to take the better: Minotaur 2 // Wizard 2 keeps its printed Fort +1.
      // A number BELOW the formula (Mohrg 11) gives way to the synthesis.
      for (const side of [sideA, sideB]) {
        const o = printedOffsets(side, epicOf(side), spans);
        for (const k of ['bab', 'fort', 'ref', 'will']) {
          if (o[k] > 0) t[k] = Math.max(t[k], aggregateTotals(side, spans)[k]);
        }
      }
    } else {
      const both = (sideA || []).concat(sideB || []);
      const o = printedOffsets(both, epicOf(both), spans);
      for (const k of ['bab', 'fort', 'ref', 'will']) t[k] += o[k];
    }
    const foldA = racialClassStandingOf(sideA || [], spans);
    const foldB = racialClassStandingOf(sideB || [], spans);
    return { bab: t.bab, fort: t.fort, ref: t.ref, will: t.will,
             lvl: Math.max(ea.length - (foldA ? foldA.folded : 0),
                           eb.length - (foldB ? foldB.folded : 0)),
             lenA: ea.length, lenB: eb.length, epicAttack, epicSave };
  }

  function applyAggregatesToSheet() {
    const totals = gestalt
      ? gestaltTotals(pickedClasses, pickedClassesB)
      : aggregateTotals(pickedClasses);
    // BAB and base saves are always what the classes compute, so this overwrites a
    // typed number (Ryan, 2026-10-31: a real discrepancy belongs in a value of its own,
    // not in these fields). The exception is a class the DB could not resolve: it adds
    // nothing here, so writing would drop its levels and the next Save would keep the loss.
    // A dormant unresolved row adds nothing either way, so it does not hold the numbers.
    const counted = countedEntries(pickedClasses).concat(gestalt ? countedEntries(pickedClassesB) : []);
    if (!counted.some(e => e._unhydrated)) {
      setNumeric('bab-1',     totals.bab);
      setNumeric('fort-base', totals.fort);
      setNumeric('ref-base',  totals.ref);
      setNumeric('will-base', totals.will);
    }
    // Rebuild #char-class textarea verbatim from entries, then append
    // the bloodline as another level segment, e.g.
    // "Scout 3 / Rogue 2 / Fireclaw Bloodline 1" — UA bloodline levels
    // are real class levels. bloodline.js owns the label + the count
    // (= slots taken in its tracker); empty until ≥1 slot is taken.
    const ta = document.getElementById('char-class');
    if (ta) {
      // A class on both gestalt sides names the class levels each entry holds:
      // "Wizard 3 (1–3) / Fighter 3 // Rogue 3 / Wizard 3 (4–6)" (entryLabel).
      const spans = currentSpans();
      // A dormant class keeps its place, named as one: "Fighter 10 (dormant)", or
      // "(recalled)" once its features are back. Neither form parses as a class level
      // (feat-prereqs' fallback reads "Name N" only), so nothing counts it from here.
      const fmt = (arr) => arr.map(e => entryLabel(e, spans) +
        (e.dormant ? (e.recalled ? ' (recalled)' : ' (dormant)') : '')).join(' / ');
      // Gestalt notation: the two sides joined by " // " (e.g.
      // "Fighter 5 / Rogue 5 // Wizard 10"). Non-gestalt is just Side A.
      let classStr = fmt(pickedClasses);
      if (gestalt) {
        classStr = [classStr, fmt(pickedClassesB)].filter(Boolean).join(' // ');
      }
      const blLabel = (window.Bloodline
        && typeof Bloodline.getClassLevelLabel === 'function')
        ? Bloodline.getClassLevelLabel() : '';
      // Separate the bloodline track(s) from the class track(s) with " // " too
      // — bloodlines are independent tracks, same as gestalt sides (and each
      // other), so e.g. "Fighter 5 // Fireclaw Bloodline 3".
      if (blLabel) classStr = classStr ? `${classStr} // ${blLabel}` : blLabel;
      ta.value = classStr;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // Total Level: only set if user hasn't manually deviated. We track
    // our last-pushed value in a data attribute; if the current value
    // matches it (or is empty), update; otherwise the user has tweaked
    // it (likely to add LA from race) and we leave it alone.
    const tl = document.getElementById('char-level');
    if (tl) {
      const prev = parseInt(tl.dataset.mcComputed || '', 10);
      const cur  = parseInt(tl.value, 10);
      const userTouched = !isNaN(cur) && !isNaN(prev) && cur !== prev;
      if (!tl.value.trim() || !userTouched) {
        tl.value = totals.lvl || '';
        tl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      tl.dataset.mcComputed = String(totals.lvl);
    }
    // XP auto-fill: when the XP field is blank, populate with the
    // minimum XP required for the current total level (PHB Table 3-2:
    // L(L-1)/2 × 1000). Avoids the rebuild-killer where the user
    // forgets to backfill XP after every class apply and the "to next
    // level" display shows nonsense. Respects any explicit user value
    // (even 0) — we only fill the empty case.
    const xp = document.getElementById('char-xp');
    if (xp && !xp.value.trim() && totals.lvl >= 1) {
      const minXp = totals.lvl * (totals.lvl - 1) / 2 * 1000;
      xp.value = String(minXp);
      xp.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return totals;
  }

  // Build the controls cluster shown at the end of the Side A row: the UA
  // fractional toggle, the Gestalt toggle, and (when gestalt) the Side A/B
  // "Apply to" selector. Always rendered, even with no classes applied, so
  // the toggles are reachable before the first Apply.
  function buildClassControls() {
    const wrap = document.createElement('span');
    wrap.style.cssText =
      'margin-left:auto; display:inline-flex; gap:0.9rem; align-items:center; ' +
      'flex-wrap:wrap; font-size:0.8em; opacity:0.9;';

    // Gestalt toggle.
    const gWrap = document.createElement('label');
    gWrap.style.cssText =
      'cursor:pointer; display:inline-flex; gap:0.25rem; align-items:center;';
    gWrap.title =
      'Gestalt (UA p.72-73): the character has two parallel class tracks ' +
      '(Side A / Side B). Each level takes the better of the two for BAB, ' +
      'saves, HD and skills, and gains every class feature of both. Turning ' +
      'this on reveals a Side B row and an "Apply to" selector.';
    const gInput = document.createElement('input');
    gInput.type = 'checkbox';
    gInput.id = 'mc-gestalt';
    gInput.checked = gestalt;
    gInput.addEventListener('change', () => {
      gestalt = gInput.checked;
      activeSide = 'A';   // reset on any toggle (see apiSetGestalt)
      afterGestaltToggle();
      if (typeof window.recalcAll === 'function') {
        try { window.recalcAll(); } catch (e) { /* non-fatal */ }
      }
    });
    gWrap.appendChild(gInput);
    gWrap.appendChild(document.createTextNode(' Gestalt'));
    wrap.appendChild(gWrap);

    // UA fractional toggle.
    const fracWrap = document.createElement('label');
    fracWrap.style.cssText =
      'cursor:pointer; display:inline-flex; gap:0.25rem; align-items:center;';
    fracWrap.title =
      'When checked, BAB and saves use the Unearthed Arcana p.73 ' +
      'fractional base bonus rules (fractions per level summed across ' +
      'all classes, then floored). When unchecked, the consolidated PHB ' +
      'model is used: levels are grouped by progression type per save / ' +
      'per BAB tier, then the formula is applied once per group (so the ' +
      '+2 good-save base only counts once per save). Applies to the ' +
      'gestalt synthesis too.';
    const fracInput = document.createElement('input');
    fracInput.type = 'checkbox';
    fracInput.id = 'mc-use-fractional';
    fracInput.checked = useFractional;
    fracInput.addEventListener('change', () => {
      useFractional = fracInput.checked;
      if (pickedClasses.length || pickedClassesB.length) {
        applyAggregatesToSheet();
        if (typeof window.recalcAll === 'function') {
          try { window.recalcAll(); } catch (e) { /* non-fatal */ }
        }
      }
    });
    fracWrap.appendChild(fracInput);
    fracWrap.appendChild(document.createTextNode(' UA fractional (p.73)'));
    wrap.appendChild(fracWrap);

    // Side selector (gestalt only): which side the Apply button targets.
    if (gestalt) {
      const selWrap = document.createElement('span');
      selWrap.style.cssText =
        'display:inline-flex; gap:0.3rem; align-items:center;';
      selWrap.appendChild(document.createTextNode('Apply to:'));
      for (const s of ['A', 'B']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mc-side-btn';
        b.dataset.side = s;
        b.textContent = `Side ${s}`;
        const on = activeSide === s;
        b.style.cssText =
          'cursor:pointer; font-size:0.95em; padding:0.1rem 0.5rem; ' +
          'border-radius:3px; color:inherit; ' +
          'border:1px solid ' + (on ? 'var(--steel)' : 'var(--gray-555)') + '; ' +
          'background:' + (on ? 'rgba(var(--steel-rgb), 0.35)' : 'transparent') + ';';
        b.addEventListener('click', () => { activeSide = s; renderClassList(); });
        selWrap.appendChild(b);
      }
      wrap.appendChild(selWrap);
    }
    return wrap;
  }

  // Render one side's chip row into listEl. `side` is 'A' | 'B' in gestalt
  // mode (drives the row label + which array a chip's × removes from) or
  // null for the single-stack "Applied:" row. `withAdvancers` gates the
  // advance-target choosers — Side A only in Phase 1 (the spell-advancement
  // subsystem is Side-A-scoped; see notes).
  function renderChipRow(listEl, entries, side, withAdvancers) {
    const label = document.createElement('span');
    label.textContent = side ? `Side ${side}:` : 'Applied:';
    label.style.cssText = 'font-size:0.85em; opacity:0.7';
    listEl.appendChild(label);

    const custByClass = collectCustomizationsByClass();
    const spans = currentSpans();
    for (const e of entries) {
      const chip = document.createElement('span');
      chip.className = 'mc-class-chip';
      chip.dataset.class = e.className;
      chip.style.cssText =
        'background:rgba(var(--steel-rgb), 0.2); padding:0.15rem 0.5rem; ' +
        'border-radius:3px; font-size:0.85em; ' +
        'display:inline-flex; gap:0.35rem; align-items:center;';
      const txt = document.createElement('span');
      txt.textContent = entryLabel(e, spans);
      // A class on both sides: say which of its levels this chip holds and what the
      // class level comes to.
      const span = spans.get(e);
      if (span && span.count > 1) {
        chip.dataset.classLevels = `${span.from}-${span.to}`;
        chip.title = `${e.className} levels ${span.from}–${span.to} of ${span.total} ` +
          `(${e.className} ${span.total} across both sides; character levels ` +
          `${span.start}–${span.end} on Side ${span.side}).`;
      }
      chip.appendChild(txt);
      const custs = custByClass.get(e.className.toLowerCase()) || [];
      for (const c of custs) {
        const tag = document.createElement('span');
        tag.className = 'mc-chip-tag';
        tag.textContent = shortenVariantName(c);
        tag.title = `${c.kind}: ${c.name}${c.race ? ' — ' + c.race : ''}` +
          (c.replaces ? `\nReplaces: ${c.replaces}` : '');
        chip.appendChild(tag);
      }
      // A custom class's tag and edit control, or a UA generic class's save
      // designation (custom-class.js). Before the ×, which stays the chip's only
      // <button> (the suites click a chip's first button to remove it).
      if (typeof CustomClass !== 'undefined' && CustomClass.decorateChip) {
        try { CustomClass.decorateChip(chip, e, side || 'A'); } catch (err) { /* never break the row */ }
      }
      // The dormant control (dormant-classes.js): span tags too, so × stays the only button.
      if (typeof DormantClasses !== 'undefined' && DormantClasses.decorateChip) {
        try { DormantClasses.decorateChip(chip, e, side || 'A'); } catch (err) { /* never break the row */ }
      }
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.title = `Remove ${e.className}`;
      x.style.cssText =
        'background:transparent; border:0; color:#c88; cursor:pointer; ' +
        'font-size:1.1em; padding:0; line-height:1;';
      x.addEventListener('click', () => removeClass(e.className, side));
      chip.appendChild(x);
      listEl.appendChild(chip);
    }

    if (withAdvancers) {
      renderAdvancerChoosers(listEl);
      renderCastsAsChoosers(listEl);
    }
  }

  function renderClassList() {
    const infoPanel = document.getElementById('class-info');
    if (!infoPanel) return;
    let list = document.getElementById('mc-classes-list');
    if (!list) {
      list = document.createElement('div');
      list.id = 'mc-classes-list';
      list.style.cssText =
        'display:flex; gap:0.4rem; flex-wrap:wrap; align-items:center; ' +
        'margin-top:0.25rem; min-height:1.6rem;';
      infoPanel.parentElement.insertBefore(list, infoPanel);
    }
    // Side B row lives directly beneath Side A; created lazily, hidden when
    // gestalt is off so the non-gestalt layout is unchanged.
    let listB = document.getElementById('mc-classes-list-b');
    if (!listB) {
      listB = document.createElement('div');
      listB.id = 'mc-classes-list-b';
      listB.style.cssText =
        'display:flex; gap:0.4rem; flex-wrap:wrap; align-items:center; ' +
        'margin-top:0.25rem; min-height:1.6rem;';
      list.parentElement.insertBefore(listB, list.nextSibling);
    }
    list.innerHTML = '';
    listB.innerHTML = '';
    listB.style.display = gestalt ? 'flex' : 'none';

    const controls = buildClassControls();

    // Nothing applied on either side → just the controls (so Gestalt /
    // fractional toggles are reachable from a fresh sheet).
    if (!pickedClasses.length && !pickedClassesB.length) {
      list.appendChild(controls);
      return;
    }

    // Side A — labeled "Side A:" in gestalt, "Applied:" otherwise. Advancer
    // choosers render here, but are sourced from the UNION of both sides
    // (track-agnostic), so a Side-B advancer's chooser appears here too.
    renderChipRow(list, pickedClasses, gestalt ? 'A' : null, true);

    // Side B — gestalt only, no advancer choosers (see renderChipRow note).
    if (gestalt) {
      renderChipRow(listB, pickedClassesB, 'B', false);
      const t = gestaltTotals(pickedClasses, pickedClassesB);
      if (t.lenA !== t.lenB) {
        const note = document.createElement('span');
        note.style.cssText =
          'flex:1 1 100%; font-size:0.8em; color:#c9a85a; ' +
          'padding:0.15rem 0.3rem;';
        note.textContent =
          `⚠ Sides uneven (A=${t.lenA}, B=${t.lenB}). Legal gestalt keeps ` +
          `both sides at the same level; stats use the higher (${t.lvl}).`;
        listB.appendChild(note);
      }
      // Same style as the uneven-sides note: a warning, not a correction. The class
      // levels still add up (classSpansOf), so the numbers stay what the player picked.
      for (const o of gestaltOverlaps()) {
        const note = document.createElement('span');
        note.className = 'mc-gestalt-overlap';
        note.style.cssText =
          'flex:1 1 100%; font-size:0.8em; color:#c9a85a; ' +
          'padding:0.15rem 0.3rem;';
        const at = o.from === o.to
          ? `character level ${o.from}` : `character levels ${o.from}–${o.to}`;
        note.textContent = o.variant
          ? `⚠ ${o.a} and ${o.b} are versions of one class, on both sides at ${at}. ` +
            `A gestalt character can't combine two versions of the same class (UA p.72).`
          : `⚠ ${o.a} is on both sides at ${at}. A gestalt character takes two ` +
            `different classes at each level (UA p.72); this counts two ${o.a} levels ` +
            `per character level.`;
        listB.appendChild(note);
      }
    }

    // A warning rather than a correction, same as the sides above: which of the two
    // the player meant is theirs to say, and the numbers stay what they picked.
    const twice = racialDoubleCount();
    if (twice) {
      const note = document.createElement('span');
      note.id = 'mc-racial-double-count';
      note.style.cssText =
        'flex:1 1 100%; font-size:0.8em; color:#c9a85a; ' +
        'padding:0.15rem 0.3rem;';
      note.textContent =
        `⚠ ${twice.race} is counted twice: the race adds ${twice.hd} racial Hit Dice ` +
        `and the ${twice.className} class adds its own, and their ability adjustments ` +
        `stack too. ` +
        (twice.raceToUse
          ? `Use the race "${twice.raceToUse}" with this class, or remove one.`
          : 'Remove one.');
      list.appendChild(note);
    }

    // Clear All clears BOTH sides; shown once total ≥ 2.
    if (pickedClasses.length + pickedClassesB.length >= 2) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = 'Clear All';
      clear.title = 'Remove all applied classes (both sides)';
      clear.style.cssText =
        'background:transparent; border:1px solid #844; color:#c88; ' +
        'cursor:pointer; font-size:0.8em; padding:0.1rem 0.4rem; ' +
        'border-radius:3px; margin-left:0.3rem;';
      clear.addEventListener('click', clearAllClasses);
      list.appendChild(clear);
    }
    list.appendChild(controls);

    // Auto-apply class-granted FIXED bonus feats (Track / Endurance /
    // Scribe Scroll / …) into the Feats tab. Reconcile-idempotent +
    // derived (not persisted), so running it on every class-list render
    // covers apply, remove, load, and the DB-ready re-resolution
    // uniformly — same model as bloodline.syncBonusFeats.
    syncClassBonusFeats();
    // A dormant class's rows and Spells sub-tab are shown as dormant. Derived, never saved,
    // so it runs on every render too (a load renders again once its panels exist,
    // reconcileClassPillars).
    syncDormantMarks();
  }

  // Mark what a dormant class owns, and unmark what it no longer does: its Special
  // Abilities rows and its Spells sub-tabs. CSS classes only (no data-* attribute, no id),
  // so a character with no dormant class gets no change to its DOM at all. A class whose
  // features are recalled, or that the other gestalt side still holds awake, is live.
  function syncDormantMarks() {
    if (typeof document === 'undefined') return;
    const live = new Set(classPool().map(classKeyOf));
    const asleep = new Map();   // key -> entry
    for (const e of dormantHeld()) {
      const k = classKeyOf(e);
      if (k && !live.has(k)) asleep.set(k, e);
    }
    const nameOf = (s) => String(s || '').trim().toLowerCase();
    document.querySelectorAll('#special-abilities-container .special-ability-entry').forEach(ta => {
      const row = ta.closest('.feat-row');
      if (!row) return;
      // Styled by the class alone (styles.css draws the "dormant" badge): a row's own
      // title and attributes are the player's and the row model's, not ours.
      row.classList.toggle('sa-dormant', asleep.has(nameOf(ta.dataset.fromClass)));
    });
    const mine = new Map();     // panel -> class name
    for (const e of asleep.values()) {
      for (const t of ['spellcasting', 'psionics', 'maneuvers', 'invocations', 'binding', 'shadowcaster']) {
        const p = findExistingCasterPanel(t, e.className);
        if (p && !p.dataset.fromRace) mine.set(p, e.className);
      }
    }
    document.querySelectorAll('#spells-content [data-caster-type]').forEach(p => {
      const name = mine.get(p);
      p.classList.toggle('caster-dormant', !!name);
      let note = p.querySelector(':scope > .caster-dormant-note');
      if (name && !note) {
        note = document.createElement('div');
        note.className = 'caster-dormant-note derived-note';
        p.prepend(note);
      }
      if (name) {
        note.textContent = `${name} is dormant: this tab is kept as it stands, and nothing ` +
          'on it can be used until the class wakes or its features are recalled.';
      } else if (note) {
        note.remove();
      }
    });
  }

  // Render per-advancer target choosers. Inserts a row below the chip
  // list for each advancer that needs UI:
  //   - Simple advancer with ≥2 eligible targets: a <select> per type.
  //   - perLevelChoice advancer (Ultimate Magus): one row per advancing
  //     PrC level, with checkboxes for prepared and spontaneous slots.
  function renderAdvancerChoosers(listEl) {
    // Meldshaping per-level picks (lead 6), drawn whether or not any SPELL advancer
    // is present: a Totem Rager advances no spellcasting.
    for (const adv of classPool()) {
      if (Array.isArray(adv.meldshapingSlots) && adv.meldshapingSlots.length) {
        renderMeldshapingChooser(listEl, adv);
      }
    }
    // Union: advancers on EITHER gestalt side get a chooser (track-agnostic).
    const advancers = classPool().filter(e =>
      e.advancesTypes && e.advancesTypes.length);
    if (!advancers.length) return;

    for (const adv of advancers) {
      // Promote here too — see promoteAdvancerIfAmbiguous. Idempotent, and it
      // preserves any allocation the player has already made.
      promoteAdvancerIfAmbiguous(adv);
      if (adv.perLevelChoice) {
        renderPerLevelChooser(listEl, adv);
      } else {
        renderSimpleChooser(listEl, adv);
        renderSimpleWarnings(listEl, adv);
      }
    }
  }

  // For classic (non-perLevel) advancers, render a ⚠ warning row whenever
  // ANY of the entry's advancesTypes has no eligible target in
  // pickedClasses. Catches the case of e.g. Mystic Theurge applied
  // without a divine caster — the picker silently dropped that
  // advancement before, with no UI feedback.
  function renderSimpleWarnings(listEl, adv) {
    const issues = [];
    for (let i = 0; i < (adv.advancesTypes || []).length; i++) {
      const t = adv.advancesTypes[i];
      const tgt = (adv.advancesTargets || [])[i];
      const eligible = eligibleTargetsForType(adv, t);
      if (!tgt && !eligible.length) {
        const typeLabel = t !== 'any' ? t
          : (adv.advancesOneOf ? adv.advancesOneOf.join(' or ') : 'spellcasting');
        issues.push(
          `no ${typeLabel} class to advance — add one to enable this`
        );
      }
    }
    if (!issues.length) return;
    const row = document.createElement('div');
    row.className = 'mc-advance-warning';
    row.style.cssText =
      'flex:1 1 100%; font-size:0.82em; color:#c88; ' +
      'padding:0.2rem 0.4rem; background:rgba(170, 80, 80, 0.08); ' +
      'border-left:2px solid #844; border-radius:0 3px 3px 0;';
    row.textContent =
      `⚠ ${adv.className} ${adv.level}: ${issues.join('; ')}.`;
    listEl.appendChild(row);
  }

  function eligibleTargetsForType(advancerEntry, typeStr) {
    // Union: a Side-A advancer can target a Side-B caster and vice versa,
    // and a casting source that is not a class (virtualCasters) as well.
    return advanceTargetPool().filter(e => {
      if (e === advancerEntry) return false;
      if (!e.classId && !e.virtual) return false;
      const ts = targetTypes(e);
      if (!ts) return false;
      return advanceTypeMatches(advancerEntry, typeStr, ts);
    });
  }

  // ── Casting that is not a class, as an advancement target (report
  // rmwsavxgc-bw67, 2026-11-23: "allow advancer prcs to advance casting from
  // non-class sources"; Ryan ruled all three sources in):
  //   monster  a class that casts AS another class (DB `spellcasting.casts_as` +
  //            the table's `casts_as_level` column: the homebrew psionic Mind
  //            Flayer manifests as a psion telepath). Its panel is created and
  //            levelled here, marked data-from-casts-as.
  //   race     a race's "casts as an Nth-level sorcerer" panel (race-picker's
  //            racial_casting panels, data-racial-as-class / -base).
  //   panel    a spellcasting or psionics panel the player added by hand.
  // Each is a VIRTUAL target: named for the class it casts as, so the
  // advancer's stored `advancesTargets` names it like any class, but it lives
  // only here and in the advancer machinery. It is never in classPool(), so no
  // BAB, save, hit die, skill or feature ever counts it. A monster or racial
  // source that "stacks with" a class the character really has (the book's
  // stacks_with) folds into that class instead (stackedCasterLevels).
  const _castsAsCache = new Map();
  function castsAsSpec(classId) {
    if (_castsAsCache.has(classId)) return _castsAsCache.get(classId);
    let spec = null;
    try {
      const row = DB.queryOne(
        "SELECT json_extract(data, '$.spellcasting') AS sc FROM entry WHERE id = ?", [classId]);
      const sc = row && row.sc ? JSON.parse(row.sc) : null;
      if (sc && typeof sc === 'object' && sc.casts_as) {
        spec = { asClass: String(sc.casts_as), stacksWith: sc.stacks_with || null,
                 classType: sc.class_type || null,
                 // A psion's primary discipline (the psionic Mind Flayer: telepath),
                 // set on the panel by refreshVirtualCasters.
                 discipline: sc.discipline || null };
      } else if (sc && typeof sc === 'object' && Array.isArray(sc.casts_as_options)
                 && sc.casts_as_options.length) {
        // A class that prints a CHOICE (Savage Species' Drider: "either as a cleric,
        // sorcerer, or wizard (chosen at 1st level)"). The player's pick is the entry's
        // `castsAsChoice`, made on the class row (renderCastsAsChoosers); none yet, no
        // panel (Ryan, 2026-11-23: "Player picks on apply").
        spec = { asClass: null, options: sc.casts_as_options.map(String),
                 stacksWith: sc.stacks_with || null, classType: sc.class_type || null };
      }
    } catch (e) { spec = null; }
    _castsAsCache.set(classId, spec);
    return spec;
  }
  function castsAsLevelAt(classId, level) {
    const table = fetchClassTable(classId);
    const row = table.filter(r => r && Number(r.level) <= Number(level))
      .sort((a, b) => Number(b.level) - Number(a.level))[0];
    if (!row) return 0;
    const v = (row.columns && row.columns.casts_as_level) ?? row.casts_as_level;
    return Number(v) || 0;
  }
  // The player's pick for a class that prints a choice, if it is one of the options.
  function castsAsChoiceOf(e, spec) {
    const c = e && e.castsAsChoice ? String(e.castsAsChoice).toLowerCase() : null;
    return c && spec && spec.options && spec.options.some(o => o.toLowerCase() === c) ? c : null;
  }
  // A row under the class list for each class that casts as a class of the player's
  // choosing. Saved on the entry (castsAsChoice, in the _multiclass stub).
  function renderCastsAsChoosers(listEl) {
    for (const e of classPool()) {
      const spec = e.classId ? castsAsSpec(e.classId) : null;
      if (!spec || !spec.options) continue;
      const row = document.createElement('div');
      row.className = 'mc-castsas-row';
      row.style.cssText =
        'flex:1 1 100%; font-size:0.82em; display:flex; gap:0.5rem; align-items:center; ' +
        'padding:0.15rem 0.4rem; background:rgba(var(--overlay-rgb), 0.03); ' +
        'border-left:2px solid var(--steel); border-radius:0 3px 3px 0;';
      const label = document.createElement('span');
      label.textContent = `${e.className} casts spells as:`;
      label.style.cssText = 'opacity:0.7;';
      const sel = document.createElement('select');
      sel.className = 'mc-castsas-select';
      sel.style.cssText =
        'background:var(--slate-1a1f29); color:var(--blue-eef); border:1px solid var(--slate-44516a); ' +
        'border-radius:3px; padding:0.05rem 0.3rem; font:inherit; font-size:1em;';
      sel.title = `Chosen at 1st level; the casting panel follows it`;
      const cur = castsAsChoiceOf(e, spec);
      sel.appendChild(new Option('— choose —', ''));
      for (const o of spec.options) {
        const opt = new Option(titleClass(o), o.toLowerCase());
        if (cur === o.toLowerCase()) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        e.castsAsChoice = sel.value || undefined;
        refreshAllSpellTabs();
        renderClassList();
      });
      row.appendChild(label);
      row.appendChild(sel);
      listEl.appendChild(row);
    }
  }
  const _classIdByName = new Map();
  function classIdByName(name) {
    const k = String(name || '').toLowerCase();
    if (_classIdByName.has(k)) return _classIdByName.get(k);
    let id = null;
    try {
      const row = DB.queryOne(
        "SELECT e.id FROM entry e LEFT JOIN book b ON b.name = e.source " +
        "WHERE e.type = 'class' AND LOWER(e.name) = ? " +
        "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, b.publication_date DESC LIMIT 1", [k]);
      id = row ? row.id : null;
    } catch (e) { id = null; }
    _classIdByName.set(k, id);
    return id;
  }
  const titleClass = (s) => String(s || '').replace(/\b\w/g, c => c.toUpperCase());
  // The tab's label. The button carries its close glyph in a child span, so its
  // whole text is "Cleric×"; read it the way spells.js's collector does. Before
  // 2026-11-26 the glyph went into the advancer target ("Cleric× (hand-added)")
  // and into saves (Quall's); hydrateStub cleans those (cleanTargetName).
  function casterTabName(panel) {
    const idx = panel.id.replace(/^caster-/, '');
    const btn = document.querySelector(`#spells-tab-bar .inner-tab[data-caster-idx="${idx}"]`);
    return btn ? btn.textContent.replace('×', '').trim() : '';
  }
  function cleanTargetName(t) {
    return typeof t === 'string' ? t.replace(/\s*×\s*(?=\(hand-added\)$)/, ' ') : t;
  }
  // The Casting Type a hand-added spellcasting panel advances as (report
  // rmwtpn3fr-jyd7, 2026-11-26: "advancers applying to non-class sources of
  // casting should still gate on casting type"). It used to be arcane AND divine
  // whatever the panel was, so an arcane-only advancer could pick a hand-added
  // Cleric. Ryan's ruling: infer it, else a select, and the select can say both
  // ("in case something is granting sha'ir casting or something similarly
  // weird"). The player's select wins; else the class the panel follows or is
  // named for; else unset, which a typed advancer skips and an "any" one takes.
  const CASTING_TYPE_SETS = { arcane: ['arcane'], divine: ['divine'], both: ['arcane', 'divine'] };
  function inferredPanelTypes(p) {
    const names = [p.querySelector('.caster-follow-class')?.value || '',
                   casterTabName(p), (p.querySelector('.caster-notes')?.value || '').trim()];
    for (const n of names) {
      if (!n) continue;
      const t = getClassType(n) ?? getClassType(titleClass(n));
      const ts = (t == null ? [] : (Array.isArray(t) ? t : [t]))
        .filter(x => x === 'arcane' || x === 'divine');
      if (ts.length) return { types: ts, from: n };
    }
    return null;
  }
  function handAddedPanelTypes(p) {
    if (p.dataset.casterType === 'psionics') return { types: ['psionic'], how: 'psionic' };
    const v = p.querySelector('.sc-casting-type')?.value || '';
    if (CASTING_TYPE_SETS[v]) return { types: CASTING_TYPE_SETS[v].slice(), how: 'set' };
    const inf = inferredPanelTypes(p);
    if (inf) return { types: inf.types, how: 'inferred', from: inf.from };
    return { types: [], how: 'unset' };
  }
  // Every non-class casting source, BEFORE stacking sources fold away.
  function castingSources() {
    const out = [];
    for (const e of classPool()) {
      if (!e.classId) continue;
      const spec = castsAsSpec(e.classId);
      const as = spec && (spec.asClass || castsAsChoiceOf(e, spec));
      const lvl = as ? castsAsLevelAt(e.classId, e.level) : 0;
      if (!lvl) continue;
      const name = titleClass(as);
      out.push({ className: name, classId: classIdByName(name), level: lvl, virtual: 'monster',
                 grantedBy: e.className, stacksWith: spec.stacksWith,
                 casterType: spec.classType === 'psionic' ? 'psionics' : 'spellcasting',
                 discipline: spec.discipline || null });
    }
    for (const p of document.querySelectorAll('#spells-content [data-from-race]')) {
      const as = p.dataset.racialAsClass;
      const type = p.dataset.casterType;
      if (!as || (type !== 'spellcasting' && type !== 'psionics')) continue;
      const name = titleClass(as);
      out.push({ className: name, classId: classIdByName(name),
                 level: parseInt(p.dataset.racialBase, 10) || 0, virtual: 'race',
                 stacksWith: p.dataset.racialStacksWith || null, casterType: type, panel: p,
                 discipline: p.dataset.racialDiscipline || null });
    }
    return out;
  }
  function stacksIntoRealClass(src, realNames) {
    return !!(src.stacksWith && realNames.has(String(src.stacksWith).toLowerCase()));
  }
  // Levels a real class gains from sources that stack with it (Nilshai's
  // sorcerer 8 with sorcerer levels; the psionic mind flayer with psion levels).
  function stackedCasterLevels(className) {
    const realNames = new Set(classPool().map(e => String(e.className || '').toLowerCase()));
    const k = String(className || '').toLowerCase();
    return castingSources()
      .filter(s => stacksIntoRealClass(s, realNames) && String(s.stacksWith).toLowerCase() === k)
      .reduce((a, s) => a + s.level, 0);
  }
  function virtualCasters() {
    const realNames = new Set(classPool().map(e => String(e.className || '').toLowerCase()));
    const kept = castingSources().filter(s => !stacksIntoRealClass(s, realNames));
    const owned = new Set();
    // A dormant class still owns its panel: it is the class's, kept as it stands, and must
    // not turn into a hand-added panel an advancer could take.
    for (const e of classPool().concat(kept, dormantHeld())) {
      // A custom class owns no panel: one the player added and named for it is a
      // hand-added panel, and an advancer can target it.
      if (e.custom) continue;
      for (const t of ['spellcasting', 'psionics']) {
        const p = findExistingCasterPanel(t, e.className);
        if (p) owned.add(p);
      }
    }
    for (const p of document.querySelectorAll(
        '#spells-content [data-caster-type="spellcasting"], #spells-content [data-caster-type="psionics"]')) {
      if (owned.has(p) || p.dataset.fromRace || p.dataset.fromCastsAs) continue;
      const tab = casterTabName(p);
      if (!tab) continue;
      const type = p.dataset.casterType;
      const typed = handAddedPanelTypes(p);
      kept.push({ className: `${tab} (hand-added)`, classId: null, level: 0, virtual: 'panel',
                  casterType: type, panel: p, types: typed.types, typedHow: typed.how,
                  typedFrom: typed.from || null });
    }
    return kept;
  }
  // A class that casts AS another class is not itself a target: its casting IS the
  // virtual source (the psionic Mind Flayer's spellcasting says class_type psionic,
  // so without this it was a second "psionic" target, the advancer was promoted to
  // per-level slots, and both slots picked the flayer, which manifests nothing of
  // its own; RQ37 caught it).
  function advanceTargetPool() {
    return classPool().filter(e => !(e.classId && castsAsSpec(e.classId)))
      .concat(virtualCasters());
  }
  function targetTypes(e) {
    if (Array.isArray(e.types)) return e.types;
    const t = getClassType(e.className);
    return t == null ? null : (Array.isArray(t) ? t : [t]);
  }
  // Level and counts for every virtual source, and the advancer bonus on a
  // hand-added panel (kept OFF its typed base: data-adv-bonus + a note beside
  // it, read through Spells.effectiveCasterLevel). Removes a casts-as panel
  // whose granting class is gone.
  function refreshVirtualCasters() {
    const virt = virtualCasters();
    // Keyed on the granting class AND the class it casts as: a Drider whose player
    // switches cleric -> wizard gives up the cleric panel.
    const key = (owner, cls) => `${owner}|${String(cls || '').toLowerCase()}`;
    const live = new Set(virt.filter(v => v.virtual === 'monster')
      .map(v => key(v.grantedBy, v.className)));
    for (const p of document.querySelectorAll('#spells-content [data-from-casts-as]')) {
      const owner = p.dataset.fromCastsAs;
      const ownedByClass = classPool().concat(dormantHeld()).some(e =>
        findExistingCasterPanel(p.dataset.casterType, e.className) === p);
      if (!live.has(key(owner, p.dataset.castsAsClass || casterTabName(p))) && !ownedByClass
          && typeof Spells?.removeCaster === 'function') {
        Spells.removeCaster(p.id.replace(/^caster-/, ''));
      }
    }
    syncHandAddedPanels(virt);
    for (const v of virt) {
      if (v.virtual === 'panel') continue;
      const eff = effectiveSpellLevel(v);
      if (!v.classId) continue;
      const panel = ensureCasterTab(v.className, eff, v.classId);
      if (v.virtual === 'monster' && panel && !panel.dataset.fromRace) {
        panel.dataset.fromCastsAs = v.grantedBy;
        panel.dataset.castsAsClass = v.className;
      }
      const pp = v.casterType === 'psionics'
        ? findExistingCasterPanel('psionics', v.className) : null;
      if (pp) {
        makeClassFieldSetter(pp, v.className)('.psi-manifester-level', String(eff));
        populatePsionicPanelCounts(pp, v.className, eff, v.classId);
        // The primary discipline the race or monster class prints (report round 7:
        // it was never set on either path). A discipline the player typed stays.
        if (v.discipline) {
          makeClassFieldSetter(pp, v.className)('.psi-discipline', titleClass(String(v.discipline)));
        }
      }
    }
    // A source that STACKS into a class the character has (the psionic mind
    // flayer's psion 9 plus psion levels, XPH p.184) is folded away above, so
    // its discipline goes onto that class's own panel (round 7 review). Blank
    // or still-auto only, like every pillar write; a typed one stays.
    const realNames = new Set(classPool().map(e => String(e.className || '').toLowerCase()));
    for (const s of castingSources()) {
      if (!s.discipline || s.casterType !== 'psionics' || !stacksIntoRealClass(s, realNames)) continue;
      const real = classPool().find(e => String(e.className || '').toLowerCase()
        === String(s.stacksWith).toLowerCase());
      const panel = real ? findExistingCasterPanel('psionics', real.className) : null;
      if (panel) makeClassFieldSetter(panel, real.className)('.psi-discipline', titleClass(String(s.discipline)));
    }
  }

  // Hand-added panels: the advancer bonus (kept OFF the typed base, as
  // data-adv-bonus + a note) and the Casting Type select, shown on hand-added
  // spellcasting panels only. Its first option says what was inferred, so an
  // unset select still tells the player what the advancers see.
  //
  // Also run after a load (reconcileClassPillars): the class hook restores the
  // advancers before Spells.loadData creates the panels, so a loaded hand-added
  // panel lost its bonus until the next class change (found 2026-11-26 with
  // Quall's shape: Walker in the Waste into a hand-added Cleric read CL 3, not 6).
  function syncHandAddedPanels(virt) {
    const hand = new Set();
    for (const v of virt) {
      if (v.virtual !== 'panel') continue;
      hand.add(v.panel);
      const eff = effectiveSpellLevel(v);
      const bonus = eff - v.level;
      const sel = v.casterType === 'psionics' ? '.psi-manifester-level' : '.sc-caster-level';
      const input = v.panel.querySelector(sel);
      if (bonus) v.panel.dataset.advBonus = String(bonus);
      else delete v.panel.dataset.advBonus;
      let note = v.panel.querySelector('.adv-cl-bonus');
      if (input && bonus && !note) {
        note = document.createElement('span');
        note.className = 'adv-cl-bonus derived-note';
        input.insertAdjacentElement('afterend', note);
      }
      if (note) {
        note.hidden = !bonus;
        note.textContent = bonus ? `+${bonus} from advancing class levels` : '';
      }
    }
    for (const p of document.querySelectorAll('#spells-content [data-caster-type="spellcasting"]')) {
      const field = p.querySelector('.sc-casting-type-field');
      if (!field) continue;
      field.hidden = !hand.has(p);
      const first = p.querySelector('.sc-casting-type option[value=""]');
      if (!first || field.hidden) continue;
      const inf = inferredPanelTypes(p);
      first.textContent = inf
        ? `Inferred: ${inf.types.map(titleClass).join(' and ')} (${inf.from})`
        : '— not set —';
    }
  }

  // Does a class whose type list is `ts` satisfy the advancer's `want`?
  // 'any' matches every caster — unless the advancer is a ONE-OF
  // (`advancesOneOf`, from the spec's `choice: 'one'`), where 'any' means
  // "any of THESE types": Sanctified Mind advances a divine caster or a
  // manifester, never a wizard. This is the whole difference between a
  // one-of advancer and a plain 'any' one; everything downstream (single
  // target, per-level promotion, slot seeding) is shared.
  function advanceTypeMatches(advancerEntry, want, ts) {
    if (want !== 'any') return ts.includes(want);
    const oneOf = advancerEntry && advancerEntry.advancesOneOf;
    return !(oneOf && oneOf.length) || ts.some(x => oneOf.includes(x));
  }

  function renderSimpleChooser(listEl, adv) {
    // Only render if at least one type has ≥2 eligible targets.
    const ambiguous = adv.advancesTypes.some(t =>
      eligibleTargetsForType(adv, t).length >= 2);
    if (!ambiguous) return;
    const row = document.createElement('div');
    row.className = 'mc-advance-row';
    row.style.cssText =
      'flex:1 1 100%; font-size:0.82em; opacity:0.9; ' +
      'display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center; ' +
      'padding:0.15rem 0.4rem; background:rgba(var(--overlay-rgb), 0.03); ' +
      'border-left:2px solid var(--steel); border-radius:0 3px 3px 0;';
    const label = document.createElement('span');
    label.textContent = `${adv.className} ${adv.level} advances:`;
    label.style.cssText = 'opacity:0.7;';
    row.appendChild(label);
    for (let i = 0; i < adv.advancesTypes.length; i++) {
      const t = adv.advancesTypes[i];
      const opts = eligibleTargetsForType(adv, t);
      if (opts.length < 2) continue;
      const sel = document.createElement('select');
      sel.style.cssText =
        'background:var(--slate-1a1f29); color:var(--blue-eef); border:1px solid var(--slate-44516a); ' +
        'border-radius:3px; padding:0.05rem 0.3rem; font:inherit; font-size:1em;';
      sel.title = `Which ${t} class should ${adv.className} advance?`;
      for (const o of opts) {
        const opt = document.createElement('option');
        opt.value = o.className;
        opt.textContent = `${o.className} (${t})`;
        if (adv.advancesTargets && adv.advancesTargets[i] === o.className) {
          opt.selected = true;
        }
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        const next = (adv.advancesTargets || []).slice();
        while (next.length <= i) next.push(null);
        next[i] = sel.value;
        adv.advancesTargets = next;
        refreshAllSpellTabs();
        renderClassList();
      });
      row.appendChild(sel);
    }
    listEl.appendChild(row);
  }

  function renderPerLevelChooser(listEl, adv) {
    const wrap = document.createElement('div');
    wrap.className = 'mc-advance-perlevel';
    wrap.style.cssText =
      'flex:1 1 100%; font-size:0.82em; ' +
      'padding:0.4rem 0.6rem; background:rgba(var(--overlay-rgb), 0.03); ' +
      'border-left:2px solid var(--steel); border-radius:0 3px 3px 0; ' +
      'display:grid; grid-template-columns:auto 1fr; gap:0.2rem 0.6rem; ' +
      'align-items:center;';
    const header = document.createElement('div');
    header.style.cssText = 'grid-column:1 / -1; opacity:0.7;';
    header.textContent =
      `${adv.className} ${adv.level} — per-level advancement` +
      (adv.requiresStyles
        ? ` (requires ${adv.requiresStyles.join(' + ')} arcane casters)`
        : '');
    wrap.appendChild(header);

    // Candidate targets per slot, PER TYPE. This used to read
    // `adv.advancesTypes[0]` and stop, which was fine while Ultimate Magus
    // (one type, two styles) was the only PrC on this path — and made a
    // Mystic Theurge's divine half literally unrenderable, since only its
    // arcane candidates were ever gathered.
    const byType = adv.advancesTypes.map(
      t => ({ type: t, candidates: eligibleTargetsForType(adv, t) }));
    const candidates = byType.length ? byType[0].candidates : [];
    // Warn if requiresStyles isn't met.
    if (adv.requiresStyles) {
      const have = new Set(candidates
        .map(c => getCasterStyle(c.className))
        .filter(Boolean));
      const missing = adv.requiresStyles.filter(s => !have.has(s));
      if (missing.length) {
        const warn = document.createElement('div');
        warn.style.cssText =
          'grid-column:1 / -1; color:#c88; font-size:0.92em; ' +
          'padding:0.2rem 0; border-bottom:1px dashed #844;';
        warn.textContent =
          `⚠ Missing ${missing.join(' + ')} arcane class — ` +
          `${adv.className}'s advancement is incomplete until you add one.`;
        wrap.appendChild(warn);
      }
    }

    for (const slot of (adv.advancementSlots || [])) {
      const lvLbl = document.createElement('span');
      lvLbl.textContent = `L${slot.prcLevel}:`;
      lvLbl.style.cssText = 'text-align:right; opacity:0.7;';
      wrap.appendChild(lvLbl);
      const slotRow = document.createElement('span');
      slotRow.style.cssText = 'display:inline-flex; flex-wrap:wrap; gap:0.5rem; align-items:center;';
      if (slot.kind === 'auto-lower') {
        renderAutoLowerSlot(slotRow, adv, slot, candidates);
      } else if (adv.requiresStyles || byType.length <= 1) {
        // Single-type (or style-driven, i.e. Ultimate Magus): one control
        // group, exactly as before.
        renderChoiceSlot(slotRow, adv, slot, candidates);
      } else {
        // Multi-type: one labelled group per type, each an independent
        // single-choice. A Mystic Theurge level advances one arcane class AND
        // one divine class — they are not alternatives to each other, so they
        // must not share a radio group.
        // A per-track schedule shows only the tracks that advance at this
        // level (a Mind Mage's 1st offers arcane targets, its 2nd psionic).
        const advancingHere = typesAdvancingAt(adv, slot.prcLevel);
        for (const { type, candidates: cands } of byType) {
          if (!cands.length || !advancingHere.includes(type)) continue;
          const grp = document.createElement('span');
          grp.style.cssText = 'display:inline-flex; gap:0.3rem; align-items:center;';
          const lbl = document.createElement('span');
          lbl.textContent = `${type}:`;
          lbl.style.cssText = 'opacity:0.55;';
          grp.appendChild(lbl);
          renderChoiceSlot(grp, adv, slot, cands, type);
          slotRow.appendChild(grp);
        }
      }
      wrap.appendChild(slotRow);
    }
    listEl.appendChild(wrap);
  }

  // The meldshaping per-level chooser (lead 6): one radio group per passed advancing
  // level, naming the base meldshapers, in renderPerLevelChooser's grid. Writes
  // through renderChoiceSlot (group 'meld', so a Soulcaster's spell picks at the same
  // level stay their own group) and refreshes the meldshaping counts, not the spells.
  function renderMeldshapingChooser(listEl, adv) {
    const wrap = document.createElement('div');
    wrap.className = 'mc-advance-perlevel mc-advance-perlevel-meld';
    wrap.style.cssText =
      'flex:1 1 100%; font-size:0.82em; ' +
      'padding:0.4rem 0.6rem; background:rgba(var(--overlay-rgb), 0.03); ' +
      'border-left:2px solid var(--steel); border-radius:0 3px 3px 0; ' +
      'display:grid; grid-template-columns:auto 1fr; gap:0.2rem 0.6rem; ' +
      'align-items:center;';
    const header = document.createElement('div');
    header.style.cssText = 'grid-column:1 / -1; opacity:0.7;';
    header.textContent = `${adv.className} ${adv.level} — meldshaping, per level`;
    wrap.appendChild(header);
    const candidates = classPool().filter(e => e !== adv && e.classId
      && INCARNUM_CLASSES.has(e.className));
    const onChange = () => { refreshAllMeldshaping(); };
    for (const slot of adv.meldshapingSlots) {
      if (slot.prcLevel > (Number(adv.level) || 0)) continue;
      const lvLbl = document.createElement('span');
      lvLbl.textContent = `L${slot.prcLevel}:`;
      lvLbl.style.cssText = 'text-align:right; opacity:0.7;';
      wrap.appendChild(lvLbl);
      const slotRow = document.createElement('span');
      slotRow.style.cssText = 'display:inline-flex; flex-wrap:wrap; gap:0.5rem; align-items:center;';
      renderChoiceSlot(slotRow, adv, slot, candidates, null, { group: 'meld', onChange });
      wrap.appendChild(slotRow);
    }
    listEl.appendChild(wrap);
  }

  // Render a choice slot: checkboxes (or radios) for each eligible
  // target, filtered by requiresStyles.
  // `forType` is set only in the multi-type case. It scopes this group's
  // radio name and, critically, scopes the WRITE: choosing a new arcane
  // target must replace the slot's arcane pick and leave its divine one
  // alone. Without that, picking Sorcerer would silently drop the Cleric.
  // `opts` (2026-12-08, the meldshaping pillar's per-level slots reuse this):
  // `group` suffixes the radio name, so a Soulcaster's spell and meld picks at one
  // level are separate groups; `onChange` replaces the spell refresh. Unset, the
  // spell pillar's behaviour is unchanged.
  function renderChoiceSlot(rowEl, adv, slot, candidates, forType, opts) {
    // Read the pool member's types, so a hand-added target keeps its type
    // (getClassType("Cleric (hand-added)") is null, and picking a new divine
    // target then left the hand-added divine one in the slot as well).
    const typeOf = (name) => {
      const e = advanceTargetPool().find(x => x.className === name);
      const t = e ? targetTypes(e) : getClassType(name);
      return Array.isArray(t) ? t : [t];
    };
    for (const cand of candidates) {
      const style = getCasterStyle(cand.className);
      // Skip candidates that don't satisfy requiresStyles, IF set.
      if (adv.requiresStyles && style &&
          !adv.requiresStyles.includes(style)) continue;
      const label = document.createElement('label');
      label.style.cssText =
        'display:inline-flex; align-items:center; gap:0.2rem; cursor:pointer;';
      const cb = document.createElement('input');
      cb.type = adv.allowsMultiAdvance ? 'checkbox' : 'radio';
      cb.name = `mc-slot-${adv.className}-${slot.prcLevel}`
              + (forType ? `-${forType}` : '')
              + (opts && opts.group ? `-${opts.group}` : '');
      cb.value = cand.className;
      cb.checked = (slot.targets || []).includes(cand.className);
      cb.addEventListener('change', () => {
        let next = (slot.targets || []).slice();
        if (adv.allowsMultiAdvance) {
          if (cb.checked) {
            if (!next.includes(cand.className)) next.push(cand.className);
          } else {
            next = next.filter(t => t !== cand.className);
          }
        } else if (forType) {
          // Replace only this type's pick. Anything in the slot belonging to
          // a DIFFERENT type is another group's business and survives.
          next = next.filter(t => !typeOf(t).includes(forType));
          if (cb.checked) next.push(cand.className);
        } else {
          next = cb.checked ? [cand.className] : [];
        }
        slot.targets = next;
        if (opts && opts.onChange) opts.onChange();
        else refreshAllSpellTabs();
        renderClassList();  // re-render to refresh auto-lower resolution
      });
      label.appendChild(cb);
      const txt = document.createTextNode(
        ` ${cand.className}${style ? ` (${style[0]})` : ''}`
      );
      label.appendChild(txt);
      rowEl.appendChild(label);
    }
  }

  // Render an auto-lower slot: shows the auto-picked target (read-only),
  // plus a tiebreaker dropdown if there's a tie.
  function renderAutoLowerSlot(rowEl, adv, slot, candidates) {
    const auto = (slot.targets || [])[0];
    const tag = document.createElement('span');
    tag.style.cssText =
      'display:inline-flex; align-items:center; gap:0.3rem; ' +
      'padding:0.05rem 0.4rem; background:rgba(var(--steel-rgb), 0.15); ' +
      'border:1px dashed var(--slate-44516a); border-radius:3px;';
    const autoLabel = document.createElement('span');
    autoLabel.style.cssText = 'opacity:0.7; font-size:0.92em;';
    autoLabel.textContent = 'auto (lower):';
    tag.appendChild(autoLabel);
    if (slot.tiedOptions && slot.tiedOptions.length > 1) {
      // Tie — render a small selector for the user's preference.
      const sel = document.createElement('select');
      sel.style.cssText =
        'background:var(--slate-1a1f29); color:var(--blue-eef); border:1px solid var(--slate-44516a); ' +
        'border-radius:3px; padding:0 0.3rem; font:inherit; font-size:1em;';
      sel.title = 'Tiebreak: which class to advance when both are equal';
      for (const opt of slot.tiedOptions) {
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = opt;
        if (opt === auto) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        slot.tieBreaker = sel.value;
        refreshAllSpellTabs();
        renderClassList();
      });
      tag.appendChild(sel);
      const note = document.createElement('span');
      note.style.cssText = 'opacity:0.6; font-size:0.85em;';
      note.textContent = '(tied)';
      tag.appendChild(note);
    } else {
      const tgt = document.createElement('b');
      tgt.textContent = auto || '—';
      tag.appendChild(tgt);
    }
    rowEl.appendChild(tag);
  }

  function removeClass(className, side) {
    // Locate the entry in the requested side, or search A then B when the
    // caller doesn't specify (e.g. external callers / non-gestalt chips).
    let arr, idx;
    if (side === 'B') { arr = pickedClassesB; idx = findClassEntry(className, arr); }
    else if (side === 'A') { arr = pickedClasses; idx = findClassEntry(className, arr); }
    else {
      idx = findClassEntry(className, pickedClasses);
      if (idx >= 0) { arr = pickedClasses; }
      else { arr = pickedClassesB; idx = findClassEntry(className, arr); }
    }
    if (idx < 0) return;
    const removed = arr.splice(idx, 1)[0];

    // Gestalt: a class can sit on BOTH sides. Its features / skills / spell
    // panels are the union, so only tear them down when NO remaining side
    // still grants this class. The monster-ext subtraction below is keyed
    // to the removed ENTRY (not the name), so it always runs.
    const otherArr = arr === pickedClasses ? pickedClassesB : pickedClasses;
    const stillGranted = findClassEntry(className, otherArr) >= 0;
    // A custom class (custom-class.js) wrote no rows, panels, fields or variants,
    // and the teardown below finds those BY NAME: a spellcasting tab the player
    // added and named for the class would go with it, typed spells and all. Only
    // its class skills are its own.
    const custom = !!removed.custom;

    if (!stillGranted && !custom) {
    // Strip this class's Special Abilities entries.
    document
      .querySelectorAll(`[data-from-class="${cssEscape(className)}"]`)
      .forEach(node => {
        const row = node.closest('.feat-row');
        if (row) row.remove();
      });

    // Remove this class's spells tab(s) if any. Must mirror the set of
    // sub-tab types ensureCasterTab can auto-create, or removing the
    // class orphans its tab (e.g. a removed Warlock leaving a stray
    // Invocations tab).
    for (const type of ['spellcasting', 'psionics', 'maneuvers',
                        'invocations', 'binding', 'shadowcaster']) {
      const panel = findExistingCasterPanel(type, className);
      if (!panel) continue;
      // A race-owned racial-initiation panel that this class merged into
      // stays put when the class is removed — the racial pass (in
      // refreshAllManeuverTabs, fired below) reverts its IL to the racial base.
      if (panel.dataset.fromRace) continue;
      const casterIdx = panel.id.replace(/^caster-/, '');
      const tabBtn = document.querySelector(
        `#spells-tab-bar .inner-tab[data-caster-idx="${casterIdx}"]`
      );
      if (tabBtn) tabBtn.remove();
      panel.remove();
    }
    } // end !stillGranted teardown

    // Drop advances pointing at the removed class so the chip-list and
    // refreshAllSpellTabs no longer try to advance a class that's gone.
    // Both sides' entries are scanned (advances live on whichever side
    // carries the advancing PrC). Not when the other side still holds the
    // class: it is not gone, and clearing the target would let the next
    // refresh hand the advancement to some other class.
    const removedKey = className.toLowerCase();
    for (const e of (stillGranted ? [] : pickedClasses.concat(pickedClassesB))) {
      if (e.advancesTargets) {
        e.advancesTargets = e.advancesTargets.map(t =>
          t && t.toLowerCase() === removedKey ? null : t);
      }
      // (ToB maneuver pillar needs no per-target cleanup — IL is computed
      // live from the registry + the current pickedClasses, all-target.)
      // Invocation pillar — same pattern.
      if (e.invocationAdvancesTarget &&
          e.invocationAdvancesTarget.toLowerCase() === removedKey) {
        e.invocationAdvancesTarget = null;
      }
      // Mystery pillar — same pattern.
      if (e.mysteryAdvancesTarget &&
          e.mysteryAdvancesTarget.toLowerCase() === removedKey) {
        e.mysteryAdvancesTarget = null;
      }
      // Meldshaping pillar — same pattern.
      if (e.meldshapingAdvancesTarget &&
          e.meldshapingAdvancesTarget.toLowerCase() === removedKey) {
        e.meldshapingAdvancesTarget = null;
      }
    }

    // Name-keyed teardown — skipped when the other side still grants this
    // class (union semantics), so removing Side-A Fighter doesn't strip the
    // Fighter features Side B still provides.
    if (!stillGranted && custom) removeClassSkills(className);
    if (!stillGranted && !custom) {
      // Strip class-granted freebie spells (Sand Shaper's Desert
      // Insight, etc.) added to any spellcasting panel's Known list.
      // We identify them by their `data-source` attribute, which
      // class-spell-additions.js prefixes with "<className> — ".
      removeClassGrantedSpells(className);

      // Clear Class Features tab fields that were auto-filled by
      // populateClassFeaturesTab for this class. `data-from-class`
      // is set when the field was empty at apply time; the user-edit
      // listener clears the marker if the user types in the field,
      // so we won't blow away any manual customizations.
      removeAutoFilledClassFeatureFields(className);
      // Strip ACFs / sub levels that targeted this class — they're
      // tied to the class and have no meaning once it's removed. Per-
      // customization notes the user wrote go with them; if you want
      // to preserve those, re-apply the class first then remove
      // individual customizations from the list.
      if (typeof ClassFeatures !== 'undefined' &&
          typeof ClassFeatures.removeCustomizationsForClass === 'function') {
        ClassFeatures.removeCustomizationsForClass(className);
      }
      // Untick class-skill checkboxes whose ONLY remaining source was
      // this class. Boxes claimed by other applied classes stay ticked.
      removeClassSkills(className);
    }
    // Subtract monster-class extensions (ability bumps + NA + size)
    // that this class applied. Stored on the removed entry by
    // applyMonsterClassExtensions on the original apply; no-op for
    // non-monster classes. Keyed to the removed ENTRY, so always runs.
    removeMonsterClassExtensions(removed);
    // A class the other gestalt side still holds keeps its starting racial
    // package: applied once for the class, it passes to the entry that remains
    // rather than being taken back.
    const heir = stillGranted ? otherArr[findClassEntry(className, otherArr)] : null;
    if (heir && removed.monsterRacial && !heir.monsterRacial) {
      heir.monsterRacial = removed.monsterRacial;
      delete removed.monsterRacial;
    }
    // …and the starting racial package (racial ability adjustments, plus the
    // descriptive fields we set — only those still marked as ours).
    removeMonsterClassRacialTraits(removed);
    if (stillGranted) {
      // Its class level just fell to the levels the other side holds: re-stamp
      // its advancement, hand its monster-class extensions to the entry that
      // remains, and bring its features and Spells sub-tab down to that level.
      syncClassStamps();
      syncSplitMonsterExtensions([className]);
      resyncClassLevel(className);
    }
    reconcileCurrentClassSkills();
    applyAggregatesToSheet();
    refreshAllSpellTabs();
    renderClassList();
    if (typeof window.recalcAll === 'function') {
      try { window.recalcAll(); } catch (e) { /* non-fatal */ }
    }
    // Same cross-module event as applyClass — see comment there.
    try {
      document.dispatchEvent(new CustomEvent('classes-changed', {
        detail: { state: pickedClasses.slice() },
      }));
    } catch (e) { /* non-fatal */ }
  }

  function clearAllClasses() {
    const total = pickedClasses.length + pickedClassesB.length;
    if (!total) return;
    if (!confirm(`Remove all ${total} applied classes?`)) return;
    // Remove each class via the normal path so spells tabs + special
    // abilities get cleaned up consistently. We snapshot the name list
    // BEFORE the loop because each removeClass() mutates pickedClasses
    // (and re-renders the chip list, which would otherwise re-bind the
    // Clear All button to fresh state mid-iteration). The defensive
    // try/catch ensures a single failed removal doesn't strand the
    // remaining classes — previously, an exception in any class's
    // removal path would short-circuit the loop, leaving the rest
    // applied (reported 2026-05-16 as "Clear All removes one at a
    // time").
    // Snapshot per side (removeClass mutates the arrays) and remove from the
    // explicit side so a class shared across both sides clears from each.
    const aNames = pickedClasses.map(e => e.className);
    const bNames = pickedClassesB.map(e => e.className);
    for (const n of aNames) {
      try { removeClass(n, 'A'); }
      catch (err) { console.warn('[class-picker] removeClass failed for', n, err); }
    }
    for (const n of bNames) {
      try { removeClass(n, 'B'); }
      catch (err) { console.warn('[class-picker] removeClass failed for', n, err); }
    }
  }

  // ============================================================
  // Sleeping and waking a class (the model is at sideArray)
  //
  // setClassDormant(name, true): the class's levels stop counting. What its features
  // DERIVED goes (the Class Features fields it filled, its class skills, its bonus feats,
  // its feature bonuses, its share of every total); what the player MADE stays: its
  // Special Abilities rows and its Spells sub-tab are kept and shown as dormant, its ACFs
  // and an advancer's choice of it are kept. setClassRecalled(name, true) brings the
  // features back at the class's level; setClassDormant(name, false) brings everything
  // back. Both return { ok, error }.
  // ============================================================

  function locateClassEntry(className, side) {
    const k = String(className || '').toLowerCase();
    const sides = side === 'B' ? [pickedClassesB] : side === 'A' ? [pickedClasses]
      : [pickedClasses, pickedClassesB];
    for (const arr of sides) {
      const i = arr.findIndex(e => String(e.className || '').toLowerCase() === k);
      if (i >= 0) return arr[i];
    }
    return null;
  }
  function dormancyState(e) {
    return { features: !e.dormant || !!e.recalled, skills: !e.dormant };
  }
  // Why an entry cannot be dormant, or null. A creature's Hit Dice are the creature.
  function dormancyRefusal(e) {
    if (e.racialHD) return `${e.className}: racial Hit Dice belong to the creature and cannot be dormant.`;
    if (monsterPool(e)) return `${e.className} is a monster class: its levels are the creature's Hit Dice.`;
    return null;
  }
  // Public-API helpers, named so the export object stays a flat brace-free literal.
  function apiGetHeld() {
    return { A: pickedClasses.slice(), B: pickedClassesB.slice() };
  }
  function apiWhyNotDormant(e) {
    return e ? dormancyRefusal(e) : 'No class.';
  }
  function setClassDormant(className, on, side) {
    const e = locateClassEntry(className, side);
    if (!e) return { ok: false, error: `${className} is not applied.` };
    if (on && !e.dormant) {
      const why = dormancyRefusal(e);
      if (why) return { ok: false, error: why };
    }
    if (!!e.dormant === !!on) return { ok: true };
    const before = dormancyState(e);
    delete e.recalled;
    if (on) e.dormant = true; else delete e.dormant;
    afterDormancyChange(e, before);
    return { ok: true };
  }
  function setClassRecalled(className, on, side) {
    const e = locateClassEntry(className, side);
    if (!e) return { ok: false, error: `${className} is not applied.` };
    if (!e.dormant) return { ok: false, error: `${className} is not dormant, so it has nothing to recall.` };
    if (!!e.recalled === !!on) return { ok: true };
    const before = dormancyState(e);
    if (on) e.recalled = true; else delete e.recalled;
    afterDormancyChange(e, before);
    return { ok: true };
  }

  // The Class Features fields a class filled in for itself (turn undead, rage, the incarnum
  // totals), when it falls asleep: the ones still marked as its auto-fill, so a value the
  // player typed stays. Not its Special Abilities rows (they carry the same marker and are
  // kept, syncDormantMarks) and nothing on a Spells sub-tab (kept as it stands).
  function clearDormantClassFields(className) {
    const fields = document.querySelectorAll(
      `[data-from-class="${String(className).replace(/"/g, '\\"')}"][id]`);
    for (const el of fields) {
      if (el.classList.contains('special-ability-entry') || el.closest('#spells-content')) continue;
      if (el.id === 'char-size' || el.id === 'char-race') continue;   // monster classes only
      el.value = '';
      delete el.dataset.fromClass;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function afterDormancyChange(e, before) {
    const name = e.className;
    const now = dormancyState(e);
    // The other gestalt side can hold the class awake: its name-keyed pieces (fields,
    // skills, rows) are that entry's as well, and stay.
    const awakeElsewhere = pickedClasses.concat(pickedClassesB)
      .some(o => o !== e && classKeyOf(o) === classKeyOf(e) && !o.dormant);
    // A custom class has no features of its own (featureClasses); only its skills move.
    const hasFeatures = !e.custom && !!e.classId && !e._unhydrated;
    if (!awakeElsewhere) {
      if (before.skills && !now.skills) removeClassSkills(name);
      if (before.features && !now.features && hasFeatures) clearDormantClassFields(name);
      // An ordinary class's table can carry creature numbers, applied per entry as its
      // monster-class extensions: Dragon Shaman's natural armor (7th+), Dragonfire Adept's
      // scales. They are class features, so they go with the features and come back with
      // them, from nothing (the record is dropped, so the re-apply adds the whole amount
      // once). (Dragon Disciple's natural armor and ability boosts are not among them: its
      // DB entry has no structured column or bonus for either, so the sheet applies neither.)
      if (before.features && !now.features && e.monsterExt) {
        removeMonsterClassExtensions(e);
        delete e.monsterExt;
      }
      if (!before.features && now.features && hasFeatures) applyMonsterClassExtensions(e, null, null);
    }
    if (!before.skills && now.skills) applyClassSkills(name);
    reconcileCurrentClassSkills();
    syncClassStamps();
    applyAggregatesToSheet();
    // Features back (recalled or awake), or a class on both sides whose class level just
    // moved: its rows, fields and Spells sub-tab at its level, rows updated where they stand.
    if ((!before.features && now.features && hasFeatures) || awakeElsewhere) resyncClassLevel(name);
    refreshAllSpellTabs();
    renderClassList();
    if (typeof window.recalcAll === 'function') {
      try { window.recalcAll(); } catch (err) { /* non-fatal */ }
    }
    // The Build Timeline (auto-built from getState) and the companion panels listen here.
    try {
      document.dispatchEvent(new CustomEvent('classes-changed', {
        detail: { state: countedEntries(pickedClasses).slice() },
      }));
    } catch (err) { /* non-fatal */ }
  }

  // ============================================================
  // Creature-as-race racial Hit Dice (synthetic class rows)
  //
  // A creature picked as a playable race (via creature-race-picker.js)
  // can carry racial Hit Dice — real HD that sit BEFORE class levels and
  // contribute their own BAB / saves / total level. We model them as a
  // synthetic pickedClasses entry (`racialHD: true`) carrying the BAB/save
  // PROGRESSION LABELS for the creature type (from data.js
  // `creatureTypeToProg`), so they pool through the exact same aggregate
  // math as any class. The entry has NO DB classId/source/monsterExt:
  //  - ability mods / natural armor / size are applied by the
  //    creature-race-picker's adjustment layer (the race-column writes),
  //    NOT via monsterExt — so they're never double-counted here.
  //  - prog is persisted DIRECTLY in the save (synthetic rows can't be
  //    rehydrated from the DB class table — see the load branch below).
  // At most one racial-HD row exists at a time (one creature-race).
  // ============================================================

  function addRacialHD(meta) {
    if (!meta || !meta.creatureRace || !meta.count || !meta.prog) return null;
    const className = `${meta.creatureRace} (racial HD)`;
    // Drop any prior racial-HD row first (only one creature-race active) —
    // from BOTH sides, since the previous one may have landed on either.
    for (const arr of [pickedClasses, pickedClassesB]) {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].racialHD) arr.splice(i, 1);
      }
    }
    // Gestalt: racial HD lands on the active side (you gestalt a creature's
    // racial HD against a class on the other track). Its prog feeds the
    // synthesis like any class; its ability/NA/size adjustments are applied
    // character-global by the creature-race-picker, not per side.
    const target = gestalt ? sideArray(activeSide) : pickedClasses;
    target.push({
      className,
      level: meta.count,
      racialHD: true,
      creatureRace: meta.creatureRace,
      creatureType: meta.creatureType || null,
      prog: {
        bab:  meta.prog.bab,
        fort: meta.prog.fort,
        ref:  meta.prog.ref,
        will: meta.prog.will,
      },
    });
    applyAggregatesToSheet();
    renderClassList();
    if (typeof window.recalcAll === 'function') {
      try { window.recalcAll(); } catch (e) { /* non-fatal */ }
    }
    try {
      document.dispatchEvent(new CustomEvent('classes-changed', {
        detail: { state: pickedClasses.slice() },
      }));
    } catch (e) { /* non-fatal */ }
    return className;
  }

  // Remove the synthetic racial-HD row. With no argument, removes
  // whichever racial-HD row is present (there's only ever one). Routes
  // through removeClass so aggregates + chip list + recalc all refresh;
  // the class-specific cleanup in removeClass no-ops for a synthetic row
  // (no DB class to match for skills / granted spells / monsterExt).
  function removeRacialHD(creatureRace) {
    if (!creatureRace) {
      // Union — the racial-HD row may sit on either gestalt side.
      const found = classPool().find(e => e.racialHD);
      if (found) removeClass(found.className);  // removeClass searches both sides
      return;
    }
    removeClass(`${creatureRace} (racial HD)`);
  }

  // ============================================================
  // Custom classes (report rmx5fwu09-3v9z; Ryan's ruling 2026-12-03)
  //
  // A class the DB does not have yet, as the player defines it: a base attack
  // progression, three base saves, a Hit Die and a class-skill list. It is a
  // synthetic entry like the racial-HD row above, `custom: true` with its own
  // `prog`, so it pools through the same BAB / save / epic / gestalt math as any
  // class, and its place in the side's list is the character levels it holds.
  // custom-class.js holds the form and the validation (the name guard); this is
  // the model, so it checks the shape and what keeps the class list whole: one
  // definition per class, and an edit that finds its class.
  //
  // With no classId it has no class features, casting panels, variants, bonus
  // feats, feature bonuses, SR / PR or monster-class changes. The readers that
  // look a class up BY NAME skip it (featureClasses, getClassLevel, getClassSkills,
  // progFor, classSkillsWithVariants, removeClass, virtualCasters,
  // getTouchACFeatures), so a DB that later gains the name changes nothing until
  // the player switches the row to the DB's class (convertCustomToDb).
  // ============================================================
  const CUSTOM_BAB = ['good', 'average', 'poor'];   // the DB's own labels
  const CUSTOM_SAVE = ['good', 'poor'];
  const CUSTOM_HIT_DICE = [4, 6, 8, 10, 12];

  // Every entry of the custom class with this name, both sides, any case.
  function customEntries(name) {
    const k = String(name || '').trim().toLowerCase();
    if (!k) return [];
    return pickedClasses.concat(pickedClassesB)
      .filter(e => e && e.custom && classKeyOf(e) === k);
  }
  // Its definition: one per class, shared by its entries on both sides.
  function customDefinition(name) {
    return customEntries(name)[0] || null;
  }
  // ClassPicker.getCustomClass: a copy of the definition, or null.
  function apiGetCustomClass(name) {
    const d = customDefinition(name);
    return d ? { className: d.className, prog: Object.assign({}, d.prog),
                 hitDie: d.hitDie, classSkills: (d.classSkills || []).slice() } : null;
  }

  // Add a custom class, or change one (`renameFrom` names the class being edited
  // when its name changes). def: { name, level, side, prog: {bab, fort, ref, will},
  // hitDie, classSkills, before?: <a class on that side>, atEnd?: true }.
  // Placed before `before`, at the end with `atEnd`, else where it stood (an edit)
  // or at the end (a new class): always at a block boundary, never inside a class.
  // Returns { ok, error? }.
  function addCustomClass(def) {
    def = def || {};
    let name = String(def.name || '').trim();
    // A new entry of a custom class already on the sheet (its other gestalt side)
    // is that class: it takes the name as the sheet writes it.
    if (!def.renameFrom && customDefinition(name)) name = customDefinition(name).className;
    const level = parseInt(def.level, 10);
    const p = def.prog || {};
    const prog = { bab: String(p.bab || ''), fort: String(p.fort || ''),
                   ref: String(p.ref || ''), will: String(p.will || '') };
    const hitDie = (def.hitDie == null || def.hitDie === '') ? null : Number(def.hitDie);
    if (!name) return { ok: false, error: 'A custom class needs a name.' };
    if (!(level >= 1)) return { ok: false, error: 'Pick a level of 1 or more.' };
    if (!CUSTOM_BAB.includes(prog.bab) ||
        !['fort', 'ref', 'will'].every(k => CUSTOM_SAVE.includes(prog[k]))) {
      return { ok: false, error: 'Base attack is good, average or poor; each save is good or poor.' };
    }
    if (hitDie != null && !CUSTOM_HIT_DICE.includes(hitDie)) {
      return { ok: false, error: 'The Hit Die is a d4, d6, d8, d10 or d12.' };
    }
    const skills = [...new Set((Array.isArray(def.classSkills) ? def.classSkills : [])
      .map(s => String(s || '').trim()).filter(Boolean))];
    const side = (gestalt && def.side === 'B') ? 'B' : 'A';
    const arr = sideArray(side);
    const oldName = def.renameFrom ? String(def.renameFrom).trim() : name;
    const oldKey = oldName.toLowerCase(), newKey = name.toLowerCase();
    const idx = findClassEntry(oldName, arr);
    if (idx >= 0 && !arr[idx].custom) {
      return { ok: false, error: `${arr[idx].className} is not a custom class.` };
    }
    // An edit finds its class on its side. An edit form left open after the class
    // was removed, or after gestalt was turned off under a Side B class, would
    // otherwise add the class again as a new one.
    if (def.renameFrom && idx < 0) {
      return { ok: false, error: `There is no ${oldName} ${gestalt ? `on Side ${side}` : 'in the class list'} ` +
        'to change any more.' };
    }
    for (const [s, list] of [['A', pickedClasses], ['B', pickedClassesB]]) {
      for (const e of list) {
        if (classKeyOf(e) !== newKey || (idx >= 0 && e === arr[idx])) continue;
        if (!e.custom) {
          return { ok: false, error: `${e.className} is already applied as a class from the DB.` };
        }
        // Renamed onto another custom class, on either side: the sync below would
        // merge the two, overwrite that class's definition, and leave a side with
        // two entries of one class. (A new entry under a name the other side holds
        // is that class, not a rename: it takes this definition below.)
        if (newKey !== oldKey) {
          return { ok: false, error: `${e.className} is already a custom class` +
            `${gestalt ? ` (Side ${s})` : ''}: remove or rename it first.` };
        }
      }
    }
    const prev = idx >= 0 ? arr.splice(idx, 1)[0] : null;
    const entry = prev || {};
    entry.className = name;
    entry.level = level;
    entry.custom = true;
    entry.prog = prog;
    entry.hitDie = hitDie;
    entry.classSkills = skills;
    let at = arr.length;
    const b = def.before ? findClassEntry(def.before, arr) : -1;
    if (b >= 0) at = b;
    else if (prev && !def.atEnd) at = Math.min(idx, arr.length);
    arr.splice(at, 0, entry);
    // One definition per class: its entry on the other side takes it, and the name.
    for (const e of pickedClasses.concat(pickedClassesB)) {
      if (e === entry || !e.custom) continue;
      const k = classKeyOf(e);
      if (k !== oldKey && k !== newKey) continue;
      e.className = name;
      e.prog = Object.assign({}, prog);
      e.hitDie = hitDie;
      e.classSkills = skills.slice();
    }
    // Its class skills, re-derived from the definition under its (new) name.
    removeClassSkills(oldName);
    if (oldName !== name) removeClassSkills(name);
    applyClassSkills(name);
    // A curated Build Timeline names the class in its rows: the rename follows it
    // there, before the tail reads the current class from it.
    if (oldName !== name) renameClassInTimeline(oldName, name);
    afterClassOrderChange();
    return { ok: true, name, side };
  }

  // Rename a class in the Build Timeline's rows (class_taken / class_taken_b), any
  // case. The timeline is read by name (getCurrentClassName, the audit), so a class
  // renamed on the class list and not there reads as two classes.
  function renameClassInTimeline(oldName, newName) {
    if (typeof CharacterHistory === 'undefined' || !CharacterHistory.get) return;
    const hist = CharacterHistory.get();
    if (!Array.isArray(hist) || !hist.length) return;
    const k = String(oldName || '').toLowerCase();
    let changed = false;
    const rows = hist.map(r => {
      if (!r || typeof r !== 'object') return r;
      const o = Object.assign({}, r);
      for (const f of ['class_taken', 'class_taken_b']) {
        if (typeof o[f] === 'string' && o[f].toLowerCase() === k && o[f] !== newName) {
          o[f] = newName;
          changed = true;
        }
      }
      return o;
    });
    if (!changed) return;
    CharacterHistory.set(rows, { reconstructed: !!(CharacterHistory.isReconstructed
      && CharacterHistory.isReconstructed()) });
    if (typeof BuildTimeline !== 'undefined' && BuildTimeline.render) {
      try { BuildTimeline.render(); } catch (e) { /* non-fatal */ }
    }
  }

  // After a class is placed between others, or moved, every class after it on that
  // side holds other character levels: the epic split, the per-level gestalt pairing
  // and the class levels of a class on both sides all moved. The afterGestaltToggle
  // tail brings those along; then the totals, the current class's skills and the
  // usual notifications, as an apply does.
  function afterClassOrderChange() {
    syncClassStamps();
    syncSplitMonsterExtensions();
    applyAggregatesToSheet();
    for (const n of classesOnBothSides()) resyncClassLevel(n);
    refreshAllSpellTabs();
    reconcileCurrentClassSkills();
    renderClassList();
    if (typeof window.recalcAll === 'function') {
      try { window.recalcAll(); } catch (e) { /* non-fatal */ }
    }
    try {
      document.dispatchEvent(new CustomEvent('classes-changed', {
        detail: { state: pickedClasses.slice() },
      }));
    } catch (e) { /* non-fatal */ }
  }

  // The DB has gained a class of this name: the custom class becomes it, on the same
  // side, in the same place, at the same level (each entry, both sides). The player's
  // click, never automatic: the book's progressions may differ from the guess.
  function convertCustomToDb(name) {
    const entries = customEntries(name);
    if (!entries.length) return { ok: false, error: `No custom class named ${name}.` };
    const cls = lookupClass(entries[0].className);
    if (!cls) {
      return { ok: false, error: `No class named ${entries[0].className} in the books in ` +
        'scope (📚).' };
    }
    const placed = [];
    for (const [s, arr] of [['A', pickedClasses], ['B', pickedClassesB]]) {
      for (const e of arr) if (entries.includes(e)) placed.push([s, e]);
    }
    // applyToSheet's refusals, asked BEFORE anything changes: past this point the
    // rows are rewritten, and a refusal there would leave a DB class with no
    // features and no class skills, its chip no longer offering the switch.
    if (!placed.every(([, e]) => parseInt(e.level, 10) >= 1)) {
      return { ok: false, error: `${entries[0].className} has no valid level to switch at.` };
    }
    const conflict = findVariantConflict(cls.class);
    if (conflict) {
      const why = conflict.kind === 'base' ? `${cls.class} is a variant of ${conflict.other}`
        : conflict.kind === 'variant' ? `${conflict.other} is a variant of ${cls.class}`
          : `${cls.class} and ${conflict.other} are variants of the same class`;
      return { ok: false, error: `${why}, and a character can't hold both: remove ` +
        `${conflict.other} first, then switch.` };
    }
    const oldName = entries[0].className;
    removeClassSkills(oldName);
    for (const [, e] of placed) {
      // The DB class where the custom one stood; applyToSheet replaces it in place.
      delete e.custom; delete e.hitDie; delete e.classSkills;
      e.className = cls.class; e.classId = cls.class_id;
      e.source = cls.source; e.version = cls.version;
      e.prog = { bab: cls.bab_progression, fort: cls.fort_progression,
                 ref: cls.ref_progression, will: cls.will_progression };
    }
    // The name matched in any case ("nova knight" for the DB's "Nova Knight"): a
    // curated timeline takes the book's spelling too, before the applies below read
    // the current class from it.
    if (oldName !== cls.class) renameClassInTimeline(oldName, cls.class);
    const keepSide = activeSide;
    const panel = document.getElementById('class-info');
    try {
      for (const [s, e] of placed) {
        if (s === 'B' && !gestalt) continue;     // an inert Side B is only renamed
        activeSide = s;
        applyToSheet(cls.class, String(e.level), panel);
      }
    } finally {
      activeSide = keepSide;
      reconcileCurrentClassSkills();
      renderClassList();
    }
    return { ok: true, name: cls.class };
  }

  // A creature name without its qualifier: "Hound Archon (Celestial)" and "Hound
  // Archon" are one creature, and so are the old "Ogre (Monster Class)" and "Ogre".
  function creatureKey(name) {
    return String(name || '').replace(/\s*\([^)]*\)/g, '')
      .replace(/\s+racial class$/i, '').trim().toLowerCase();
  }

  // The creatures a monster class IS. A slash names two (Succubus/Incubus), and a
  // variant is also its parent: Merrow uses "all information from the ogre class".
  function monsterClassCreatures(entry) {
    const out = new Set(creatureKey(entry.className).split('/').map(s => s.trim()));
    const row = DB.queryOne(
      "SELECT json_extract(data, '$.variant_of') AS variant_of FROM entry WHERE id = ?",
      [entry.classId]);
    if (row && row.variant_of) out.add(creatureKey(row.variant_of));
    return out;
  }

  // A creature's names: the one given, and any other name its race entry prints. Planar
  // Handbook's "chain devils (also called kytons)" is Savage Species' Kyton, and its
  // avoral guardinal is Savage Species' "Avoral (guardinal)", so race Chain Devil with
  // class Kyton (Devil) is one creature counted twice (report r-mc-race-swap-na).
  function creatureKeys(creatureName) {
    const keys = new Set();
    const k = creatureKey(creatureName);
    if (!k) return keys;
    keys.add(k);
    const rows = DB.query(
      "SELECT json_extract(data, '$.also_known_as') AS aka FROM entry "
      + "WHERE type = 'race' AND name = ? COLLATE NOCASE "
      + "AND json_extract(data, '$.also_known_as') IS NOT NULL", [String(creatureName).trim()]);
    for (const r of rows || []) {
      let aka = [];
      try { aka = JSON.parse(r.aka); } catch (e) { /* not a list */ }
      for (const a of (Array.isArray(aka) ? aka : [])) {
        const ak = creatureKey(a);
        if (ak) keys.add(ak);
      }
    }
    return keys;
  }

  function monsterClassFor(creatureName) {
    const keys = creatureKeys(creatureName);
    if (!keys.size) return null;
    // Union of both sides: one character, however the two tracks divide it.
    return classPool().find(e => {
      if (!monsterPool(e)) return false;
      const names = monsterClassCreatures(e);
      return [...keys].some(k => names.has(k));
    }) || null;
  }

  // Double-count guard: true when the monster CLASS for this creature is applied. The
  // class brings its own Hit Dice and ability ramp, so the creature's racial Hit Dice and
  // ability adjustments on top of it count everything twice.
  function hasMonsterClassFor(creatureName) {
    return !!monsterClassFor(creatureName);
  }

  // The race and the monster class on this character when they are the same creature,
  // or null. Read from the current classes rather than at either pick, so the order they
  // were applied in and a reload cannot matter. Different creatures are fine: a gnoll
  // slain by a vampire rises as "a gnoll 1st-level vampire spawn" (Libris Mortis p.34).
  function racialDoubleCount() {
    const racial = classPool().find(e => e.racialHD);
    const cls = racial && monsterClassFor(racial.creatureRace);
    if (!cls) return null;
    const asRace = DB.queryOne(
      "SELECT name FROM entry WHERE type = 'race' AND name = ? COLLATE NOCASE LIMIT 1",
      [`${cls.className.replace(/\s*\(monster class\)\s*$/i, '')} (Monster Class)`]);
    return { race: racial.creatureRace, hd: racial.level, className: cls.className,
             raceToUse: asRace ? asRace.name : null };
  }

  // ── Hit Dice a creature ability's save DC halves (ability-dc.js, round 7) ──
  // The Hit Dice the matching entries add, each as levelGroups counts it: a racial-HD
  // row its count, a monster or racial class the Hit Dice its own class levels reach
  // (classSpansOf places a class on both gestalt sides), an ordinary class its levels.
  // BOTH gestalt sides count, and never gestalt's better-of-two-sides (expandTrack): a
  // monster class's Hit Dice are the creature's even at levels where the other side's
  // class supersedes them (Ryan, round 7; Savage Species p.114, "Use only the
  // creature's monster Hit Dice", savage_species L12125-12130).
  function monsterHitDice(match) {
    const spans = currentSpans();
    let n = 0;
    for (const side of (gestalt ? [pickedClasses, pickedClassesB] : [pickedClasses])) {
      for (const e of side) {
        if (!e || !match(e)) continue;
        if (e.racialHD) { n += Math.max(0, Number(e.level) || 0); continue; }
        const pool = monsterPool(e);
        if (!pool) continue;
        if (fractionalDieReplaced(pool, side)) continue;
        const s = spans.get(e);
        n += s ? pool.at(s.to).hd - pool.at(s.from - 1).hd : pool.at(e.level).hd;
      }
    }
    return n;
  }
  // Racial Hit Dice: "10 + 1/2 attacker's racial HD + attacker's ability modifier"
  // (MM p.6). The monster race's racial-HD row plus every monster or racial class.
  // When the race and the monster class are the same creature (racialDoubleCount), both
  // count, as they do in BAB and Hit Dice: the sheet warns there rather than correcting
  // one number, and the DC chip repeats the warning.
  function racialHitDice() {
    return monsterHitDice(() => true);
  }
  // "<x>'s HD from class levels", a monster class's own feature (Savage Species): the
  // Hit Dice that class's levels add. An ordinary class adds one per level.
  function classHitDice(className) {
    const k = String(className || '').trim().toLowerCase();
    if (!k) return 0;
    const mine = (e) => !e.racialHD && classKeyOf(e) === k;
    const entries = (gestalt ? pickedClasses.concat(pickedClassesB) : pickedClasses).filter(e => e && mine(e));
    if (!entries.length) return 0;
    if (entries.some(e => monsterPool(e))) return monsterHitDice(mine);
    return classLevelOf(entries[0]);
  }

  // ============================================================
  // Save / Load persistence
  //
  // Monkey-patch Character.collectData / loadData. On save, append
  // `_multiclass` with the current state. On load, restore the array
  // and re-render the chip list. Aggregates are not recomputed HERE, because the
  // variants they read load after this, but they are recomputed before the load ends:
  // App.loadData reaches Bloodline.loadData, whose bloodline-changed event runs
  // applyAggregatesToSheet. So a saved BAB or base save does not survive a load, by
  // ruling (see applyAggregatesToSheet). MC12 pins it, so moving that event flips no
  // behaviour silently.
  //
  // Gestalt: Side A persists as `_multiclass` exactly as before; Side B
  // (when gestalt is on) persists as the parallel `_multiclassB`, plus a
  // `_gestalt: true` flag. Both arrays use the SAME stub-mapping and
  // hydration helpers below, so Side B inherits every save-stability
  // property (name+source resolution, racial-HD reconstruction, the
  // advancement pillars). Old saves carry neither key → gestalt off,
  // Side B empty, behavior byte-identical.
  // ============================================================

  // Serialize one picked-class entry to its compact save stub. Strips the
  // prog object (rehydrated from the DB on load) except for synthetic
  // racial-HD rows and custom classes, which have no DB class and carry prog
  // directly.
  function mapEntryToStub(e) {
    const stub = {
      className: e.className, level: e.level,
      classId:   e.classId,   version: e.version,
      source:    e.source,
      advancesTypes:   e.advancesTypes,
      advancesLevels:  e.advancesLevels,
      advancesTargets: e.advancesTargets,
      advancesOneOf:   e.advancesOneOf,
      perLevelChoice:         e.perLevelChoice,
      advancingLevels:        e.advancingLevels,
      advancingLevelsByType:  e.advancingLevelsByType,
      autoAdvanceLowerLevels: e.autoAdvanceLowerLevels,
      requiresStyles:         e.requiresStyles,
      allowsMultiAdvance:     e.allowsMultiAdvance,
      advancementSlots:       e.advancementSlots,
      invocationAdvancesLevels:  e.invocationAdvancesLevels,
      invocationAdvancesTarget:  e.invocationAdvancesTarget,
      invocationAdvancingLevels: e.invocationAdvancingLevels,
      mysteryAdvancesLevels:  e.mysteryAdvancesLevels,
      mysteryAdvancesTarget:  e.mysteryAdvancesTarget,
      mysteryAdvancingLevels: e.mysteryAdvancingLevels,
      meldshapingAdvancesLevels:  e.meldshapingAdvancesLevels,
      meldshapingAdvancesTarget:  e.meldshapingAdvancesTarget,
      meldshapingAdvancingLevels: e.meldshapingAdvancingLevels,
      meldshapingSlots:           e.meldshapingSlots,
      monsterExt: e.monsterExt,
      castsAsChoice: e.castsAsChoice,
      monsterRacial: e.monsterRacial,
      racialHD:     e.racialHD || undefined,
      creatureRace: e.creatureRace || undefined,
      creatureType: e.creatureType || undefined,
      prog:         e.racialHD ? e.prog : (e.custom ? e.prog : undefined),
      // A custom class's definition (custom-class.js): it is its own source.
      custom:       e.custom || undefined,
      hitDie:       e.custom ? e.hitDie : undefined,
      classSkills:  e.custom ? e.classSkills : undefined,
      // Dormant classes (see sideArray). Written only when set, so a class that never
      // slept saves exactly as before; `recalled` means nothing without `dormant`.
      dormant:      e.dormant ? true : undefined,
      recalled:     (e.dormant && e.recalled) ? true : undefined,
    };
    // A row this build could not resolve writes back what it was loaded from, so a
    // field it does not know is kept for the build that does: a newer build's custom
    // class read by an older one, which gives no BAB and saves but must not lose the
    // definition on the next Save (main has a downstream user on `git pull`).
    if (e._unhydrated && e._savedStub && typeof e._savedStub === 'object') {
      const out = Object.assign({}, e._savedStub);
      for (const [k, v] of Object.entries(stub)) if (v !== undefined) out[k] = v;
      // The dormancy flags are this build's own and the player's latest word: a class woken
      // while unresolved must not sleep again because the stub it came from said so.
      for (const k of ['dormant', 'recalled']) if (stub[k] === undefined) delete out[k];
      return out;
    }
    return stub;
  }

  // Reconstruct one picked-class entry from its save stub. Three branches:
  // synthetic racial-HD (no DB lookup), DB-resolution failure (preserved
  // as `_unhydrated` so save round-trips it forward), and the normal
  // name+source-resolved class. Used for BOTH sides.
  function hydrateStub(stub) {
    // Advancer targets saved with the tab's close glyph ("Cleric× (hand-added)",
    // see casterTabName) are named the way the pool names them now. A copy, so
    // the save object itself is left as it was handed in.
    if (stub && (Array.isArray(stub.advancesTargets) || Array.isArray(stub.advancementSlots))) {
      stub = Object.assign({}, stub);
      if (Array.isArray(stub.advancesTargets)) {
        stub.advancesTargets = stub.advancesTargets.map(cleanTargetName);
      }
      if (Array.isArray(stub.advancementSlots)) {
        stub.advancementSlots = stub.advancementSlots.map(s =>
          (s && Array.isArray(s.targets))
            ? Object.assign({}, s, { targets: s.targets.map(cleanTargetName) }) : s);
      }
    }
    // A dormant class (see sideArray) comes back dormant down every branch but racial Hit
    // Dice, which a creature cannot set aside. Set only when saved, so an entry from a
    // save without the flags is the object it always was.
    const dormancy = (o) => {
      if (stub.dormant) {
        o.dormant = true;
        if (stub.recalled) o.recalled = true;
      }
      return o;
    };
    // Synthetic racial-HD rows (creature-as-race) carry their own prog and
    // have no DB class — reconstruct directly, before any DB lookup.
    if (stub.racialHD) {
      return {
        className: stub.className,
        level: stub.level,
        racialHD: true,
        creatureRace: stub.creatureRace,
        creatureType: stub.creatureType || null,
        prog: stub.prog ||
          { bab: null, fort: null, ref: null, will: null },
      };
    }
    // Custom classes (custom-class.js) carry their own definition and have no DB
    // class: rebuilt directly, before any DB lookup, so a load before the DB is
    // ready restores them whole. Down the DB path a custom stub came back
    // unresolved with no progression, and BAB and saves stopped being written at
    // all. A custom class stays custom when the DB has since gained its name; its
    // chip offers the switch (convertCustomToDb).
    if (stub.custom) {
      const p = stub.prog || {};
      const hd = Number(stub.hitDie);
      return dormancy({
        className: stub.className,
        level: stub.level,
        custom: true,
        prog: { bab: p.bab || null, fort: p.fort || null,
                ref: p.ref || null, will: p.will || null },
        hitDie: CUSTOM_HIT_DICE.includes(hd) ? hd : null,
        classSkills: Array.isArray(stub.classSkills)
          ? stub.classSkills.filter(s => typeof s === 'string') : [],
      });
    }
    // Resolve by name+source FIRST (entry.id renumbers on DB rebuild).
    const cls = resolveMulticlassStub(stub);
    if (!cls) {
      // Preserve the stub so save doesn't drop it. While one of these is on
      // the sheet, applyAggregatesToSheet leaves the saved BAB and saves alone.
      return dormancy({
        className: stub.className,
        level: stub.level,
        classId: stub.classId,
        source: stub.source,
        version: stub.version,
        prog: { bab: null, fort: null, ref: null, will: null },
        _unhydrated: true,
        // Everything it was loaded from, written back as it was (mapEntryToStub).
        _savedStub: stub,
        advancesTypes:   stub.advancesTypes   || undefined,
        advancesLevels:  stub.advancesLevels  || undefined,
        advancesTargets: stub.advancesTargets || undefined,
        castsAsChoice:   stub.castsAsChoice   || undefined,
        advancesOneOf:   stub.advancesOneOf   || undefined,
        perLevelChoice:         stub.perLevelChoice         || undefined,
        advancingLevels:        stub.advancingLevels        || undefined,
        advancingLevelsByType:  stub.advancingLevelsByType  || undefined,
        autoAdvanceLowerLevels: stub.autoAdvanceLowerLevels || undefined,
        requiresStyles:         stub.requiresStyles         || undefined,
        allowsMultiAdvance:     stub.allowsMultiAdvance     || undefined,
        advancementSlots:       stub.advancementSlots       || undefined,
        invocationAdvancesLevels:  stub.invocationAdvancesLevels  || undefined,
        invocationAdvancesTarget:  stub.invocationAdvancesTarget  || undefined,
        invocationAdvancingLevels: stub.invocationAdvancingLevels || undefined,
        mysteryAdvancesLevels:  stub.mysteryAdvancesLevels  || undefined,
        mysteryAdvancesTarget:  stub.mysteryAdvancesTarget  || undefined,
        mysteryAdvancingLevels: stub.mysteryAdvancingLevels || undefined,
        meldshapingAdvancesLevels:  stub.meldshapingAdvancesLevels  || undefined,
        meldshapingAdvancesTarget:  stub.meldshapingAdvancesTarget  || undefined,
        meldshapingAdvancingLevels: stub.meldshapingAdvancingLevels || undefined,
        meldshapingSlots:           stub.meldshapingSlots           || undefined,
        monsterExt: stub.monsterExt || undefined,
        monsterRacial: stub.monsterRacial || undefined,
      });
    }
    return dormancy({
      className: cls.class || stub.className,
      level: stub.level,
      classId: cls.class_id,
      source: cls.source || stub.source,
      version: cls.version || stub.version,
      prog: {
        bab:  cls.bab_progression,
        fort: cls.fort_progression,
        ref:  cls.ref_progression,
        will: cls.will_progression,
      },
      advancesTypes:   stub.advancesTypes   || undefined,
      advancesLevels:  stub.advancesLevels  || undefined,
      advancesTargets: stub.advancesTargets || undefined,
      castsAsChoice:   stub.castsAsChoice   || undefined,
      advancesOneOf:   stub.advancesOneOf   || undefined,
      perLevelChoice:        stub.perLevelChoice         || undefined,
      advancingLevels:        stub.advancingLevels        || undefined,
      advancingLevelsByType:  stub.advancingLevelsByType  || undefined,
      autoAdvanceLowerLevels: stub.autoAdvanceLowerLevels || undefined,
      requiresStyles:         stub.requiresStyles         || undefined,
      allowsMultiAdvance:     stub.allowsMultiAdvance     || undefined,
      advancementSlots:       stub.advancementSlots       || undefined,
      invocationAdvancesLevels:  stub.invocationAdvancesLevels  || undefined,
      invocationAdvancesTarget:  stub.invocationAdvancesTarget  || undefined,
      invocationAdvancingLevels: stub.invocationAdvancingLevels || undefined,
      mysteryAdvancesLevels:  stub.mysteryAdvancesLevels  || undefined,
      mysteryAdvancesTarget:  stub.mysteryAdvancesTarget  || undefined,
      mysteryAdvancingLevels: stub.mysteryAdvancingLevels || undefined,
      meldshapingAdvancesLevels:  stub.meldshapingAdvancesLevels  || undefined,
      meldshapingAdvancesTarget:  stub.meldshapingAdvancesTarget  || undefined,
      meldshapingAdvancingLevels: stub.meldshapingAdvancingLevels || undefined,
      meldshapingSlots:           stub.meldshapingSlots           || undefined,
      monsterExt: stub.monsterExt || undefined,
      monsterRacial: stub.monsterRacial || undefined,
    });
  }

  function installPersistenceHooks() {
    // Character is declared `const` at the top of character.js so it's
    // in the global lexical scope but NOT a property of `window` —
    // reference it bare. typeof guards against it being absent (e.g.
    // if someone loads the modules in a different order).
    if (typeof Character === 'undefined' || Character._mcHooked) return;
    Character._mcHooked = true;
    const origCollect = Character.collectData;
    const origLoad    = Character.loadData;
    Character.collectData = function () {
      const out = origCollect.apply(this, arguments) || {};
      // Save-stability: persist the `data-from-class` markers that
      // setIfEmpty stamped on auto-filled fields (Turn Undead per-day,
      // Rage rounds, etc.). Without this, the field VALUES survive
      // save/load via the normal collect path, but the MARKERS are
      // lost — so a subsequent class-remove can't clean those fields.
      // Stored as a flat {fieldId: className} map; tiny payload.
      const markers = {};
      document.querySelectorAll('[data-from-class]').forEach(el => {
        if (el.id) markers[el.id] = el.dataset.fromClass;
      });
      if (Object.keys(markers).length) out._fromClassMarkers = markers;
      // Side A — unchanged shape (`_multiclass`). prog is stripped and
      // rehydrated from the DB on load; see mapEntryToStub.
      if (pickedClasses.length) {
        out._multiclass = pickedClasses.map(mapEntryToStub);
      }
      // Gestalt: persist the flag + Side B. Both keys are omitted when
      // they'd be empty/false, so a non-gestalt save is byte-identical to
      // the pre-gestalt format.
      if (gestalt) out._gestalt = true;
      if (pickedClassesB.length) {
        out._multiclassB = pickedClassesB.map(mapEntryToStub);
      }
      if (useFractional) out._fractionalBaseBonus = true;
      return out;
    };
    Character.loadData = function (data) {
      const ret = origLoad.apply(this, arguments);
      // An open custom-class form edits the previous character's class (New runs
      // this too).
      if (typeof CustomClass !== 'undefined' && CustomClass.closeForm) CustomClass.closeForm();
      pickedClasses = [];
      useFractional = !!(data && data._fractionalBaseBonus);
      // Side A (`_multiclass`) and Side B (`_multiclassB`) hydrate through
      // the same hydrateStub helper — see its comment for the three
      // resolution branches (racial-HD / unhydrated / name+source).
      if (data && Array.isArray(data._multiclass)) {
        for (const stub of data._multiclass) pickedClasses.push(hydrateStub(stub));
      }
      // Gestalt mode + Side B. Absent keys → off / empty, so old saves load
      // exactly as before. activeSide is transient UI state — reset to A on
      // every load so a prior character's Side-B selection can't leak.
      gestalt = !!(data && data._gestalt);
      activeSide = 'A';
      pickedClassesB = [];
      if (data && Array.isArray(data._multiclassB)) {
        for (const stub of data._multiclassB) pickedClassesB.push(hydrateStub(stub));
      }
      // A class on both gestalt sides advances by its class level: bring the Side A
      // entry's advancement stamps there (a save written since already holds them, and
      // this re-derives the same values). Model only; no field is written on load.
      syncClassStamps();
      renderClassList();
      // Save-stability: restore `data-from-class` markers stamped by
      // setIfEmpty during the original session. The field values are
      // already restored via origLoad; we just re-apply the dataset
      // attribute + the clear-on-edit listener so a subsequent class
      // removal can still clean these fields. See collectData above
      // for the matching emit logic.
      if (data && data._fromClassMarkers && typeof data._fromClassMarkers === 'object') {
        // Saves can name a class this character never had: markers used to
        // survive a character swap, and the next Save wrote them in. Dropping
        // those here means each such save heals the next time it is saved.
        const ownClasses = new Set(
          pickedClasses.concat(pickedClassesB).map(c => c.className));
        for (const [id, className] of Object.entries(data._fromClassMarkers)) {
          if (!ownClasses.has(className)) continue;
          const el = document.getElementById(id);
          if (!el) continue;
          el.dataset.fromClass = className;
          if (!el.dataset.fromClassWired) {
            el.dataset.fromClassWired = '1';
            el.addEventListener('input', (ev) => {
              if (ev.isTrusted) delete el.dataset.fromClass;
            });
          }
        }
      }
      // Stamp dataset.mcComputed so the loaded total-level value is
      // recognized as "computed by us" (not a manual deviation) on the
      // next Apply.
      const tl = document.getElementById('char-level');
      if (tl && (pickedClasses.length || pickedClassesB.length)) {
        const totals = gestalt
          ? gestaltTotals(pickedClasses, pickedClassesB)
          : aggregateTotals(pickedClasses);
        tl.dataset.mcComputed = String(totals.lvl);
      }
      // Class skills run AFTER all other modules' loadData (Skills.loadData
      // would otherwise reset the checkboxes from saved state). Deferred
      // to the next tick so this re-tags loaded skill rows with their
      // class-skill sources for proper untick-on-remove tracking. Gestalt:
      // both sides contribute class skills (the union), so re-tag from A∪B.
      if (pickedClasses.length || pickedClassesB.length) {
        setTimeout(() => {
          // A dormant class gives no class skills (see sideArray).
          for (const e of countedEntries(pickedClasses)) applyClassSkills(e.className);
          if (gestalt) for (const e of countedEntries(pickedClassesB)) applyClassSkills(e.className);
          reconcileCurrentClassSkills();
        }, 0);
      }
      return ret;
    };
  }

  // Resolve a saved `_multiclass` stub against the current DB. Tries
  // (name + source + version) first, then (name + version), then
  // (name + any), then the saved classId as a last resort. Returns
  // null when no candidate is found OR the DB isn't loaded yet — the
  // caller preserves the stub as an `_unhydrated` entry in either
  // case so the chip still renders and a later save round-trips the
  // data forward.
  function resolveMulticlassStub(stub) {
    if (typeof DB === 'undefined' || !DB.isLoaded()) return null;
    if (!stub) return null;
    const name = stub.className;
    // Name + source + version (most specific — picks the exact entry
    // even when the same class name appears in multiple books).
    if (name && stub.source && stub.version) {
      const r = DB.queryOne(
        "SELECT id AS class_id, name AS class, version, source, "
        + "json_extract(data, '$.bab_progression')  AS bab_progression, "
        + "json_extract(data, '$.fort_progression') AS fort_progression, "
        + "json_extract(data, '$.ref_progression')  AS ref_progression, "
        + "json_extract(data, '$.will_progression') AS will_progression "
        + "FROM entry WHERE name = ? COLLATE NOCASE AND source = ? "
        + "AND version = ? AND type IN ('class','prc') LIMIT 1",
        [name, stub.source, stub.version]);
      if (r) return r;
    }
    // Name + version (handles source rename without changing version).
    // NOTE: must qualify `name` and `version` with `e.` here — the
    // LEFT JOIN on `book b ON b.name = e.source` makes bare `name`
    // ambiguous (book table has its own `name` column). This bug was
    // introduced in the 2026-05-18 brittle-id fix and surfaced when
    // a saved character with `_multiclass` was loaded, throwing a
    // "ambiguous column name: name" exception that aborted the rest
    // of Character.loadData mid-load (so the rest of the sheet
    // appeared blank).
    if (name && stub.version) {
      const r = DB.queryOne(
        "SELECT e.id AS class_id, e.name AS class, e.version, e.source, "
        + "json_extract(e.data, '$.bab_progression')  AS bab_progression, "
        + "json_extract(e.data, '$.fort_progression') AS fort_progression, "
        + "json_extract(e.data, '$.ref_progression')  AS ref_progression, "
        + "json_extract(e.data, '$.will_progression') AS will_progression "
        + "FROM entry e LEFT JOIN book b ON b.name = e.source "
        + "WHERE e.name = ? COLLATE NOCASE AND e.version = ? "
        + "AND e.type IN ('class','prc') "
        + "ORDER BY b.publication_date DESC LIMIT 1",
        [name, stub.version]);
      if (r) return r;
    }
    // Name only (any version, prefer 3.5 + newest source).
    if (name) {
      const r = DB.queryOne(
        "SELECT e.id AS class_id, e.name AS class, e.version, e.source, "
        + "json_extract(e.data, '$.bab_progression')  AS bab_progression, "
        + "json_extract(e.data, '$.fort_progression') AS fort_progression, "
        + "json_extract(e.data, '$.ref_progression')  AS ref_progression, "
        + "json_extract(e.data, '$.will_progression') AS will_progression "
        + "FROM entry e LEFT JOIN book b ON b.name = e.source "
        + "WHERE e.name = ? COLLATE NOCASE AND e.type IN ('class','prc') "
        + "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, "
        + "         b.publication_date DESC LIMIT 1",
        [name]);
      if (r) return r;
    }
    // Last resort: the saved id (brittle — entry.id renumbers on
    // every DB rebuild, so this can resolve to the WRONG class).
    // Guarded by a type+name check so an id that now points to a
    // completely different class drops through to the unhydrated
    // fallback rather than silently swapping.
    if (stub.classId) {
      const r = DB.queryOne(
        "SELECT id AS class_id, name AS class, version, source, "
        + "json_extract(data, '$.bab_progression')  AS bab_progression, "
        + "json_extract(data, '$.fort_progression') AS fort_progression, "
        + "json_extract(data, '$.ref_progression')  AS ref_progression, "
        + "json_extract(data, '$.will_progression') AS will_progression "
        + "FROM entry WHERE id = ? AND type IN ('class','prc')",
        [stub.classId]);
      // Only honor the id-based hit if its name matches the stub's
      // (case-insensitive) — protects against id reassignment.
      if (r && (!name || r.class.toLowerCase() === name.toLowerCase())) {
        return r;
      }
    }
    return null;
  }

  // Re-hydrate any `_unhydrated` entries once the DB becomes ready.
  // Covers the race where the user loads a character (via the saved-
  // characters dropdown or a JSON import) before DB.ready resolves —
  // the load preserved the stub data; this fills in prog so a
  // subsequent recalc has the right BAB / save progressions.
  function rehydrateUnhydratedClasses() {
    if (typeof DB === 'undefined' || !DB.isLoaded()) return;
    // Re-resolve any `_unhydrated` stubs in one side's array, in place.
    const rehydrateArray = (arr) => {
      let n = 0;
      for (let i = 0; i < arr.length; i++) {
        const e = arr[i];
        if (!e._unhydrated) continue;
        const cls = resolveMulticlassStub({
          className: e.className, level: e.level,
          classId: e.classId, source: e.source, version: e.version,
        });
        if (!cls) continue;
        arr[i] = Object.assign({}, e, {
          className: cls.class || e.className,
          classId:   cls.class_id,
          source:    cls.source || e.source,
          version:   cls.version || e.version,
          prog: {
            bab:  cls.bab_progression,
            fort: cls.fort_progression,
            ref:  cls.ref_progression,
            will: cls.will_progression,
          },
          _unhydrated: false,
        });
        delete arr[i]._unhydrated;
        delete arr[i]._savedStub;   // resolved: it saves as any class does
        n++;
      }
      return n;
    };
    // Both sides — a gestalt Side B stub can be unhydrated on a load-before-
    // DB-ready race just like Side A.
    const changed = rehydrateArray(pickedClasses) + rehydrateArray(pickedClassesB);
    if (changed) {
      console.log(`[class-picker] re-hydrated ${changed} class entr` +
                  `${changed === 1 ? 'y' : 'ies'} after DB ready`);
      syncClassStamps();
      renderClassList();
    }
  }

  function lookupClass(typedName) {
    const key = (typedName || '').trim().toLowerCase();
    if (!key) return null;
    const list = classIndex.get(key);
    if (!list || !list.length) return null;
    return list[0]; // 3.5 preferred (sorted that way)
  }

  // The base class a variant replaces (Chaos Monk → "Monk"), or null for a
  // non-variant. Resolves through the class index, which now carries
  // `variant_of`. Degrades to null when the class isn't in scope (e.g. a
  // book-filtered-out variant on a loaded save) — no conflict is reported.
  function variantBaseOf(className) {
    const c = lookupClass(className);
    return c && c.variant_of ? c.variant_of : null;
  }

  // Variant ⇄ base mutual exclusion. A variant class is a FULL replacement
  // for its base, so a character can't hold both — nor two different
  // variants of the same base (each replaces the same class). Returns the
  // first conflicting picked class (across BOTH gestalt sides — base/variant
  // is a class-identity clash regardless of track) or null. `applyingName`
  // re-applied at a new level is fine: self is skipped by name.
  function findVariantConflict(applyingName) {
    const eq = (a, b) =>
      String(a || '').toLowerCase() === String(b || '').toLowerCase();
    const base = variantBaseOf(applyingName);   // base if applying a variant
    for (const e of pickedClasses.concat(pickedClassesB)) {
      if (eq(e.className, applyingName)) continue;            // self (level bump)
      if (base && eq(e.className, base))                      // variant over its base
        return { other: e.className, kind: 'base' };
      if (eq(variantBaseOf(e.className), applyingName))       // base under a picked variant
        return { other: e.className, kind: 'variant' };
      if (base && eq(variantBaseOf(e.className), base))       // sibling variant of same base
        return { other: e.className, kind: 'sibling' };
    }
    return null;
  }

  // Cache parsed class_table per class entry id.  Hit rate is high because
  // we hit the same class multiple times during a recompute cycle (every
  // applied class queries levelData + levelsUpTo + getSpellcastingDataAtLevel).
  const classTableCache = new Map();

  function fetchClassTable(classId) {
    if (classTableCache.has(classId)) return classTableCache.get(classId);
    const row = DB.queryOne(
      "SELECT json_extract(data, '$.class_table') AS class_table, "
      + "json_extract(data, '$.variant_of') AS variant_of, source "
      + "FROM entry WHERE id = ?", [classId]);
    let arr = [];
    if (row && row.class_table) {
      try { arr = JSON.parse(row.class_table) || []; }
      catch (e) { console.warn('[class-picker] bad class_table JSON', e); }
    }
    if (!Array.isArray(arr)) arr = [];
    // A variant that prints no table uses its parent's. Savage Species L21180:
    // "Scrags use all information from the troll class". The entry stays as printed
    // and the reference resolves here, on the way out.
    if (!arr.length && row && row.variant_of) {
      const parent = DB.queryOne(
        "SELECT id FROM entry WHERE type IN ('class','prc') AND name = ? AND source = ?",
        [row.variant_of, row.source]);
      if (parent && parent.id !== classId) arr = fetchClassTable(parent.id);
    }
    classTableCache.set(classId, arr);
    return arr;
  }

  // `natural_armor_stacking` ("overlap" = use-higher, vs the default additive)
  // for a class, cached. Drives the overlap-vs-add decision in
  // applyMonsterClassExtensions (DFA "Scales" overlaps the racial NA; Dragon
  // Shaman / Ogre add).
  const naStackingCache = new Map();
  function fetchNaStacking(classId) {
    if (naStackingCache.has(classId)) return naStackingCache.get(classId);
    const row = DB.queryOne(
      "SELECT json_extract(data, '$.natural_armor_stacking') AS s "
      + "FROM entry WHERE id = ?", [classId]);
    const v = (row && row.s) ? String(row.s) : null;
    naStackingCache.set(classId, v);
    return v;
  }

  // Stringify a per-row spells_per_day value into the JSON the rest of
  // class-picker.js expects ("spells_per_day_json" used to be a TEXT
  // column with a JSON array). Same for spells_known.
  function rowToLevelDetail(row) {
    if (!row) return null;
    const spd = row.spells_per_day;
    const sk  = row.spells_known;
    return {
      level: row.level,
      special: row.special || '',
      // The caster-advancement cell ("+1 level of existing arcane spellcasting
      // class"). Canonically `row.spellcasting` since DB build 2026-10-07;
      // before that the same text sat in `spells_per_day` as a string, which
      // the preview below still falls back to for an older blob.
      advance_text: typeof row.spellcasting === 'string' ? row.spellcasting : null,
      spells_per_day_json:
        spd === undefined || spd === null ? null : JSON.stringify(spd),
      spells_known_json:
        sk === undefined || sk === null ? null : JSON.stringify(sk),
      // Per-level psionic counts are canonically `row.columns.*` (the DB
      // coerces every count column there — canonical_fields.CLASS_TABLE_
      // COLUMN_COERCE). `power_points_per_day` is a THIRD legacy spelling
      // that predates the canon; the bare `row.*` reads are the fallback for
      // a DB blob built before the coercion shipped.
      power_points_per_day: cols(row).power_points_day
        ?? row.power_points_per_day ?? row.power_points_day ?? null,
      powers_known: cols(row).powers_known ?? row.powers_known ?? null,
      max_power_level: cols(row).max_power_level
        ?? row.max_power_level ?? row.max_power_level_known ?? null,
    };
  }

  // A class_table row's canonical per-level column block (never null).
  function cols(row) {
    return (row && row.columns && typeof row.columns === 'object')
      ? row.columns : {};
  }

  function levelData(classId, level) {
    const table = fetchClassTable(classId);
    const row = table.find(r => Number(r.level) === Number(level));
    return rowToLevelDetail(row);
  }

  function levelsUpTo(classId, level) {
    const table = fetchClassTable(classId);
    return table
      .filter(r => Number(r.level) <= Number(level))
      .map(r => ({ level: r.level, special: r.special || '' }))
      .sort((a, b) => a.level - b.level);
  }

  // ============================================================
  // Monster-class extensions (Savage Species)
  // ============================================================
  //
  // Savage Species monster classes (Ogre, Drider, Centaur, Half-Ogre,
  // etc.) extend their class_table rows with per-level `size`,
  // `natural_armor`, `racial_hd`, and `ability_changes` fields. These
  // are racial-template-style adjustments that need to actually
  // affect the character sheet's Template ability column, Natural
  // Armor field, and Size select when the class is applied.
  //
  // `ability_changes` is the DELTA at each level (e.g. L2 ogre adds
  // +2 Str / +2 Con). `natural_armor`, `size`, `racial_hd` are
  // cumulative — they're the TOTAL value at that level. Aggregation
  // sums ability_changes across L1..applied-level, and takes the
  // most-recent non-null value of the cumulative fields.

  // Monster class SR. The table says when, and sometimes how much; otherwise the "Spell
  // Resistance" class feature does. The shapes across the 22 monster classes that have it:
  //   a row with its own number, "SR 13" (Azer) or "spell resistance 17" (Chain Devil 12)
  //   a row with its own rule, "spell resistance 10 + class level" (Avoral Guardinal)
  //   a bare row, with the rule in the feature: 10 + class level (Mind Flayer), or
  //   11 + HD from class levels (Sea Hag). HD means Hit Dice, not levels: Sea Hag 8 is
  //   3d8, so 14, the sea hag's own SR. "Level" is level in the monster class, not the
  //   character's (Savage Species p.26).
  // The latest row at or below `atLevel` governs, since Chain Devil changes rule at 12th.
  // Flesh Golem's Magic Immunity "supersedes the golem's spell resistance ability".
  // Returns the SR value at `atLevel`, or null (class grants none / not reached).
  // `kind` 'power' reads a class's POWER resistance the same way (the homebrew
  // psionic Mind Flayer, 2026-11-23); one function so SR and PR cannot drift.
  function getSpellResistanceValue(classId, table, atLevel, kind = 'spell') {
    // A racial class's "class level" is the standard levels it grants (its table's
    // Class Level column): Drow 4th is class 2nd, so 11 + class level is 13, not 15
    // (Drow of the Underdark L23921-23922, L23934-23953). The race's SR reads it
    // (RacePicker.racialSpellResistance, via racialClassStanding), so none here.
    const owner = monsterPool({ classId });
    if (owner && owner.racial) return null;
    const power = kind === 'power';
    const words = power ? /power resistance/i : /spell resistance/i;
    const level = Number(atLevel);
    const row = (table || [])
      .filter(r => (power ? /power resistance|\bPR\b/i : /spell resistance|\bSR\b/i)
        .test((r && r.special) || ''))
      .filter(r => Number(r.level) <= level)
      .pop();
    if (!row) return null;
    const entry = DB.queryOne(
      "SELECT json_extract(data,'$.class_features') AS cf FROM entry WHERE id = ?",
      [classId]);
    let feats = [];
    try { feats = entry && entry.cf ? JSON.parse(entry.cf) : []; } catch (e) { return null; }
    if (!Array.isArray(feats)) feats = [];
    const text = (f) => String((f && (f.description || f.text)) || '');
    const superseding = feats.find(f => /supersedes[^.]*spell resistance/i.test(text(f)));
    if (!power && superseding && level >= Number(superseding.level_acquired)) return null;
    const rule = DND35.parseResistance(row.special, kind)
      || DND35.parseResistance(
        text(feats.find(f => words.test((f && f.name) || ''))), kind);
    if (!rule) return null;
    if (!rule.per) return rule.base;
    // Past the table the numbers stop, as they do for BAB and saves.
    const held = Math.min(level, Number(table[table.length - 1].level));
    const pool = rule.per === 'hd' ? monsterPool({ classId }) : null;
    return rule.base + (pool ? pool.at(held).hd : held);
  }

  // `forEntry` (optional): the entry the extensions are for. A monster class on both
  // gestalt sides is one class, so ONE entry carries its extensions at its class level —
  // the Side A entry, which speaks for the class (classSpansOf) — and the Side B entry
  // carries a recorded nothing. Splitting the extensions by level range instead would
  // break the overlap rule (Dragonfire Adept's Scales use the higher of two numbers,
  // which a difference of two numbers cannot express). The record of nothing matters:
  // an entry with no record at all is inferred to have written its overlap value
  // (unrecordedOverlapNA), which would count the Scales twice.
  function getMonsterClassExtensions(classId, atLevel, forEntry) {
    if (forEntry) {
      const s = currentSpans().get(forEntry);
      if (s && s.count > 1) {
        const whole = getMonsterClassExtensions(classId, s.total);
        if (!whole || s.primary === forEntry) return whole;
        return { abilityMods: {}, naturalArmor: 0, size: null, racialHD: 0,
                 spellResistance: null, naStacking: whole.naStacking };
      }
    }
    const table = fetchClassTable(classId);
    if (!table.length) return null;
    // A class is "monster-flavored" if any row carries the SS-style
    // extension fields. Non-monster classes never enter this code path.
    const isMonsterClass = table.some(r =>
      r.natural_armor != null || r.size != null ||
      r.racial_hd != null ||
      (Array.isArray(r.ability_changes) && r.ability_changes.length));
    if (!isMonsterClass) return null;
    const abilityMods = {};
    let naturalArmor = 0;
    let size = null;
    let racialHD = 0;
    for (const r of table) {
      if (Number(r.level) > Number(atLevel)) continue;
      // A list since DB build 2026-10-31. An older deployed DB holds a dict on 7 classes,
      // and throwing here half-applies the class, with its BAB and saves never written.
      const changes = Array.isArray(r.ability_changes) ? r.ability_changes
        : Object.entries(r.ability_changes || {}).map(([ability, modifier]) => ({ ability, modifier }));
      for (const ch of changes) {
        // DB schema uses "Str" / "Con" — uppercase 3-letter for the
        // sheet's `${ab}-template` IDs.
        const ab = String(ch.ability || '').toUpperCase().slice(0, 3);
        if (!ab) continue;
        abilityMods[ab] = (abilityMods[ab] || 0) + (Number(ch.modifier) || 0);
      }
      if (r.natural_armor != null) naturalArmor = Number(r.natural_armor) || 0;
      if (r.size) size = r.size;
      if (r.racial_hd != null) racialHD = Number(r.racial_hd) || 0;
    }
    const spellResistance = getSpellResistanceValue(classId, table, atLevel);
    return { abilityMods, naturalArmor, size, racialHD, spellResistance,
             naStacking: fetchNaStacking(classId) };
  }

  // ---- The CREATURE's natural armor: one rule, for every use-higher reader ----
  //
  // #ac-natural is ONE shared field holding the race's NA, each monster class's,
  // each template's AND whatever stacks on top (an amulet's enhancement bonus, a
  // hand entry). A use-higher rule - Dragonfire Adept's Scales, a lich's "+5 or
  // the base creature's, whichever is better" - compares against the creature's
  // natural armor only (Ryan, 2026-11-04, on Kell: field 7 = 3 mind flayer + 4
  // that stack). So it is summed from its SOURCES, never read off the field:
  // race (re-derived from the DB, since ownership markers do not survive a load),
  // the recorded contribution of every class, every applied template.
  // template-picker.js calls this too (ClassPicker.creatureNaturalArmor); it is
  // the only implementation.
  //
  // `exclude` leaves one class entry out: the overlap path compares a class
  // against everything EXCEPT itself.
  function creatureNaturalArmor(opts) {
    const exclude = opts && opts.exclude;
    let n = 0;
    try {
      if (window.RacePicker && typeof RacePicker.racialNaturalArmor === 'function') {
        n += RacePicker.racialNaturalArmor() || 0;
      }
    } catch (e) { /* no race: 0 */ }
    try {
      if (window.TemplatePicker && typeof TemplatePicker.getApplied === 'function') {
        for (const t of TemplatePicker.getApplied()) n += t.naturalArmorAdded || 0;
      }
    } catch (e) { /* no templates: 0 */ }
    const entries = pickedClasses.concat(gestalt ? pickedClassesB : [])
      .filter(e => e && e !== exclude);
    const unrecorded = [];
    for (const e of entries) {
      if (e.monsterExt) {
        n += (e.monsterExt.appliedNA != null ? e.monsterExt.appliedNA
                                             : e.monsterExt.naturalArmor) || 0;
      } else if (e.classId) {
        unrecorded.push(e);
      }
    }
    for (const e of unrecorded) n += unrecordedOverlapNA(e.classId, e.level, n);
    return n;
  }

  // A save can hold an OVERLAP class whose contribution was never recorded. Kess
  // (saves/active/kess.json) has Dragonfire Adept 3 with no monsterExt, and her
  // field's 2 is max(kobold 1, Scales 2) - the Scales are in it. Treat such an
  // entry as having written what the overlap rule would have written: max(0,
  // its value - the creature's other NA). Comparing against the whole field
  // happened to get her right, and was wrong for every enhancement bonus; a
  // creature-only rule that ignored this case would add her Scales a second
  // time. An ADDITIVE class with no record still counts 0, as before: whether it
  // was ever written cannot be told.
  function unrecordedOverlapNA(classId, level, others) {
    const ext = getMonsterClassExtensions(classId, level);
    if (!ext || ext.naStacking !== 'overlap' || !ext.naturalArmor) return 0;
    return Math.max(0, ext.naturalArmor - others);
  }

  // Apply (or re-apply) monster-class extensions to the sheet. Diffs
  // against `prevExt` (the previously-applied extensions for this
  // SAME class, captured BEFORE the entry was replaced) and applies
  // only the delta — so re-applying Ogre 2 → Ogre 3 only adds the
  // L3 changes, not the full L1..L3 stack again. Stores the new
  // extensions on entry.monsterExt for removeClass to subtract.
  // `prevLevel` is the replaced entry's level, used only when that entry
  // recorded nothing (see unrecordedOverlapNA).
  function applyMonsterClassExtensions(entry, prevExt, prevLevel) {
    const ext = getMonsterClassExtensions(entry.classId, entry.level, entry);
    if (!ext) return;
    entry.monsterExt = ext;
    // Ability mods → Template column (matches template-picker's
    // pattern; multiple monster-classy things stack additively).
    for (const ab of ['STR','DEX','CON','INT','WIS','CHA']) {
      const prev = (prevExt && prevExt.abilityMods && prevExt.abilityMods[ab]) || 0;
      const next = ext.abilityMods[ab] || 0;
      const delta = next - prev;
      if (delta === 0) continue;
      const el = document.getElementById(`${ab.toLowerCase()}-template`);
      if (!el) continue;
      const cur = parseInt(el.value, 10) || 0;
      el.value = String(cur + delta);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // Natural armor → #ac-natural.
    //   * Default (additive): the class IMPROVES natural armor — Ogre, Dragon
    //     Shaman ("Natural Armor (Ex)"). Contribution = the raw cumulative value.
    //   * "overlap" stacking: the class's NA does NOT stack with the creature's
    //     existing NA — you use the higher (DFA "Scales"). Per Ryan's rule
    //     (2026-06-12): effective NA = max(base NA, overlap value) + enhancements.
    //     So this class's NET contribution = max(0, value − the creature's NA
    //     from everything else). Without this, a kobold (NA 1) taking DFA got
    //     1 + 2 = 3 instead of max(1, 2) = 2.
    //     "Everything else" is the CREATURE's NA (creatureNaturalArmor), never
    //     the field minus this class: the field also holds the enhancements, so
    //     a kobold wearing +2 that took DFA 2 got 3 instead of max(1,2) + 2 = 4
    //     (Ryan, 2026-11-04).
    // `ext.appliedNA` records the net amount actually written so re-level and
    // removal subtract exactly that (and old saves without it fall back to the
    // raw value they applied additively — migration-safe).
    const na = document.getElementById('ac-natural');
    const others = (ext.naStacking === 'overlap')
      ? creatureNaturalArmor({ exclude: entry }) : 0;
    let prevApplied;
    if (prevExt && prevExt.appliedNA != null) prevApplied = prevExt.appliedNA;
    else if (prevExt) prevApplied = prevExt.naturalArmor || 0;
    else if (prevLevel != null && entry.classId) {
      // Re-applying an entry that recorded nothing: what did it already write?
      prevApplied = unrecordedOverlapNA(entry.classId, prevLevel, others);
    } else prevApplied = 0;
    let appliedNA = ext.naturalArmor;
    if (ext.naStacking === 'overlap' && na) {
      appliedNA = Math.max(0, ext.naturalArmor - others);
    }
    ext.appliedNA = appliedNA;
    const deltaNA = appliedNA - prevApplied;
    if (deltaNA !== 0 && na) {
      const cur = parseInt(na.value, 10) || 0;
      na.value = String(cur + deltaNA);
      na.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // Size → #char-size, but only if either (a) this class owns the
    // current value (data-from-class === className) so we can refresh
    // it on re-apply, or (b) the user hasn't deviated from Medium
    // default. The data-from-class marker rides on top of the existing
    // _fromClassMarkers persistence so it survives save/load.
    if (ext.size) claimMonsterSize(entry, ext.size);
    // Spell resistance (SS monster classes; report rmsfg9i54) is no longer
    // written here. Two writers each filling an empty box kept whichever ran
    // FIRST, not the higher, and either one's removal blanked the box while
    // the other still granted SR (report r-sr-two-sources). Character's
    // syncSpellResistance now pulls ext.spellResistance for every class
    // (via spellResistanceAt) plus the race's, and keeps the best.
  }

  // Re-own the extensions of every monster class held on both gestalt sides (and of any
  // class named in `alsoNames`: one that just stopped being on both). Each entry moves
  // from what it recorded to what it should carry now (getMonsterClassExtensions with
  // the entry): the Side A entry everything at the class level, the Side B entry
  // nothing, or each entry its own levels again once the class is on one side. A class
  // never held on both sides is not touched, so this changes nothing for anyone else.
  // Writes fields, so it runs on a class change or a gestalt switch, never on load.
  function syncSplitMonsterExtensions(alsoNames) {
    const names = new Set(classesOnBothSides().map(n => n.toLowerCase()));
    for (const n of (alsoNames || [])) names.add(String(n).toLowerCase());
    if (!names.size) return;
    const spans = currentSpans();
    const same = (a, b) => !!a && !!b
      && (a.naturalArmor || 0) === (b.naturalArmor || 0)
      && (a.size || null) === (b.size || null)
      && ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].every(ab =>
        ((a.abilityMods || {})[ab] || 0) === ((b.abilityMods || {})[ab] || 0));
    for (const e of pickedClasses.concat(pickedClassesB)) {
      if (!e || !names.has(classKeyOf(e))) continue;
      if (!e.classId || e.racialHD || e._unhydrated) continue;
      if (!spans.has(e)) continue;          // Side B while gestalt is off: inert
      const want = getMonsterClassExtensions(e.classId, e.level, e);
      if (!want || same(e.monsterExt, want)) continue;
      applyMonsterClassExtensions(e, e.monsterExt, e.level);
    }
  }

  // Size → #char-size when this class owns it already, the field is at its default, or
  // the field holds the race's size: the class's size at its level is the creature's
  // size now. An air elemental is Small as a race and Large at Air Elemental 13, and the
  // race's Small used to block the class for good (report r-mc-race-swap-na). A size
  // the player chose by hand is left alone.
  function claimMonsterSize(entry, size) {
    const sizeSel = document.getElementById('char-size');
    if (!sizeSel || !size) return;
    const ownedByThis = sizeSel.dataset.fromClass === entry.className;
    const looksDefault = sizeSel.value === '' || sizeSel.value === 'Medium';
    const raceHeld = !sizeSel.dataset.fromClass && !!(window.RacePicker
      && typeof RacePicker.appliedSize === 'function' && RacePicker.appliedSize());
    if (!(ownedByThis || looksDefault || raceHeld)) return;
    if (sizeSel.value !== size) {
      sizeSel.value = size;
      sizeSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sizeSel.dataset.fromClass = entry.className;
  }

  // After a race change: the latest monster class with a size at its level claims the
  // field again, since the old race may have been holding it (race Ogre, class Ogre 6,
  // then race "Ogre (Monster Class)" is Large from the class, not from the old race).
  function reassertMonsterSize() {
    const sizeSel = document.getElementById('char-size');
    if (!sizeSel || sizeSel.dataset.fromClass) return;
    const owner = classPool().filter(e => e && e.monsterExt && e.monsterExt.size).pop();
    if (owner) claimMonsterSize(owner, owner.monsterExt.size);
  }

  // ============================================================
  // Savage Species STARTING racial package (report rms28htsv-bypk)
  // ============================================================
  //
  // applyMonsterClassExtensions above walks class_table ROWS — the per-level
  // progression (size, natural armor, racial HD, ability_changes). That is the
  // ramp. What it never applied is the creature's STARTING racial package,
  // which the DB carries in the class's `racial_traits` block: the level-1
  // ability adjustments, movement modes, creature type, and languages. So a
  // player who took Ogre 1 got the +3 natural armor and Medium size, but not
  // Giant type, 40 ft. speed, Giant language, or the starting Str +2/Int -4/
  // Cha -4.
  //
  // ONE HOME (RQ3 leftovers, 2026-11-23; Ryan: "Fill Race if empty"). The class's
  // `racial_traits` is the book's printed list ({name, description}), not the
  // structured block this code used to read, so for months it applied nothing.
  // The structured package lives on the "<X> (Monster Class)" RACE entry (56 of
  // them, Savage Species): ability adjustments, type, speed, senses, languages.
  // So taking the class fills an EMPTY #char-race with that race, and the race
  // picker applies it exactly as if the player had typed it, with its own delta
  // model for natural armor and size and its own teardown. Never over a race the
  // player has: the bare "Ogre" would be the MM Ogre's package (Str +10, Con +4),
  // which is what the "(Monster Class)" race exists to avoid, and MC9 warns about.
  //
  // LEVEL-INDEPENDENT: a starting package, set once when the class is first taken,
  // tracked on `entry.monsterRacial` ({ race }) and carried forward on level-ups.
  // Saves from before this carry the old record ({ abilityMods, setRace, ... });
  // removeMonsterClassRacialTraits still takes those back.
  //
  // Which race: "<base> (Monster Class)", where base is the class's `variant_of`
  // (the homebrew psionic mind flayers vary Savage Species' Mind Flayer) or its own
  // name less a size suffix ("Air Elemental, Large" -> "Air Elemental"). The race
  // must come from the class's own book, or for a variant from the book of the class
  // it varies: Libris Mortis's Mummy class is an undead class laid over a base race
  // ("the same as that of the base race"), and Savage Species' "Mummy (Monster
  // Class)" is not its race.
  function monsterClassRaceName(entry) {
    if (!entry || !entry.className) return null;
    try {
      const cls = entry.classId ? DB.queryOne(
        "SELECT source, json_extract(data, '$.variant_of') AS v FROM entry WHERE id = ?",
        [entry.classId]) : null;
      const variantOf = cls && cls.v ? String(cls.v) : null;
      const base = (variantOf || entry.className).replace(/,\s*(?:large|huge|small)$/i, '');
      const books = new Set([cls ? cls.source : entry.source]);
      if (variantOf) {
        for (const r of DB.query(
            "SELECT DISTINCT source FROM entry WHERE type IN ('class','prc') AND LOWER(name) = ?",
            [variantOf.toLowerCase()])) books.add(r.source);
      }
      const row = DB.query(
        "SELECT name, source FROM entry WHERE type = 'race' AND LOWER(name) = ?",
        [`${base} (Monster Class)`.toLowerCase()]).find(r => books.has(r.source));
      return row ? row.name : null;
    } catch (e) { return null; }
  }

  function applyMonsterClassRacialTraits(entry, alreadyApplied) {
    if (alreadyApplied) {                 // starting package — apply once
      entry.monsterRacial = alreadyApplied;
      return;
    }
    if (!getMonsterClassExtensions(entry.classId, entry.level)) return;
    const race = monsterClassRaceName(entry);
    const el = document.getElementById('char-race');
    if (!race || !el || String(el.value || '').trim()) return;   // fill only an EMPTY race
    el.value = race;
    el.dataset.fromClass = entry.className;
    if (window.RacePicker && typeof RacePicker.applyByName === 'function') {
      RacePicker.applyByName(race);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    entry.monsterRacial = { race };
  }

  // Inverse. The race the class filled in goes back out only while #char-race
  // still holds it and still carries the class's marker: a race the player typed
  // over it (MC9's "Mind Flayer") is theirs. The race picker takes back its own
  // writes. Below that, an older save's record ({ abilityMods, setType, ... },
  // from when the class wrote the package itself) is taken back field by field.
  function removeMonsterClassRacialTraits(removedEntry) {
    const applied = removedEntry && removedEntry.monsterRacial;
    if (!applied) return;
    if (applied.race) {
      const el = document.getElementById('char-race');
      if (el && el.value.trim() === applied.race
          && el.dataset.fromClass === removedEntry.className) {
        if (window.RacePicker && typeof RacePicker.resetWrites === 'function') {
          RacePicker.resetWrites();
        }
        el.value = '';
        delete el.dataset.fromClass;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      delete removedEntry.monsterRacial;
      return;
    }
    for (const [ab, val] of Object.entries(applied.abilityMods || {})) {
      const el = document.getElementById(`${ab.toLowerCase()}-race`);
      if (!el) continue;
      el.value = String((parseInt(el.value, 10) || 0) - val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const clearIfOurs = (id) => {
      const el = document.getElementById(id);
      if (el && el.dataset.fromClass === removedEntry.className) {
        el.value = '';
        delete el.dataset.fromClass;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    if (applied.setRace) clearIfOurs('char-race');
    if (applied.setType) clearIfOurs('char-type');
    (applied.setSpeeds || []).forEach(clearIfOurs);
    if (applied.setLangs) clearIfOurs('languages');
    delete removedEntry.monsterRacial;
  }

  // Inverse of applyMonsterClassExtensions — runs from removeClass.
  // Subtracts the stored ability mods + natural armor, clears the
  // size if we were the ones who set it.
  function removeMonsterClassExtensions(removedEntry) {
    const ext = removedEntry && removedEntry.monsterExt;
    if (!ext) return;
    for (const ab of ['STR','DEX','CON','INT','WIS','CHA']) {
      const mod = ext.abilityMods[ab] || 0;
      if (mod === 0) continue;
      const el = document.getElementById(`${ab.toLowerCase()}-template`);
      if (!el) continue;
      const cur = parseInt(el.value, 10) || 0;
      el.value = String(cur - mod);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // Subtract the NET amount this class actually contributed (appliedNA).
    // Old saves predating the overlap fix have no appliedNA → fall back to the
    // raw cumulative value, which is what they added additively.
    const naApplied = (ext.appliedNA != null) ? ext.appliedNA : (ext.naturalArmor || 0);
    if (naApplied) {
      const na = document.getElementById('ac-natural');
      if (na) {
        const cur = parseInt(na.value, 10) || 0;
        na.value = String(cur - naApplied);
        na.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    if (ext.size) {
      const sizeSel = document.getElementById('char-size');
      if (sizeSel && sizeSel.dataset.fromClass === removedEntry.className) {
        // Give the field back: to the race's size (Medium when it has none), then to
        // any other monster class with a size of its own.
        delete sizeSel.dataset.fromClass;
        if (window.RacePicker && typeof RacePicker.reapplySize === 'function') {
          RacePicker.reapplySize();
        } else if (sizeSel.value !== 'Medium') {
          sizeSel.value = 'Medium';
          sizeSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const others = classPool().filter(e => e !== removedEntry && e.monsterExt
          && e.monsterExt.size);
        if (others.length) claimMonsterSize(others[others.length - 1], others[others.length - 1].monsterExt.size);
      }
    }
    // Spell resistance: nothing to clear — Character.syncSpellResistance
    // recomputes from the classes that remain on the next recalc.
  }

  // Detect spell-advancing PrC. Returns { types: [...], levels: N } or null.
  // Source A: count class_level rows up to `level` whose `special` text
  //   contains the "+1 level of existing (arcane|divine|manifesting)
  //   spellcasting class" marker. Each match contributes +1 advancement.
  // Source B: hardcoded HARDCODED_ADVANCERS for parser-missed PrCs;
  //   advancesLevels == picked level when advancesAllLevels is true.
  // A class with its own spells_per_day progression casts from THAT table
  // (indexed by its own level) — so it is not a spell-ADVANCER, even if the DB
  // carries a stray `advancement` spec. Ur-Priest and Blighter (Complete
  // Divine) are both mis-flagged this way; a class either has its own table or
  // advances another's, never both. (The DB metadata is also wrong for those
  // two — worth fixing there — but this guard makes the sheet correct
  // regardless of data quality.) Report rmsecrtmc.
  function classHasOwnSpellsPerDay(classId) {
    const table = fetchClassTable(classId);
    return table.some((r) => Array.isArray(r.spells_per_day)
      && r.spells_per_day.some((x) => x !== '-' && x != null));
  }

  function detectSpellAdvancement(className, classId, level) {
    if (classHasOwnSpellsPerDay(classId)) return null;
    const rows = levelsUpTo(classId, level);
    const types = new Set();
    // WHICH PrC levels advance, not just how many. Needed by the per-level
    // allocation UI, which used to be reachable only by Ultimate Magus and is
    // now offered to any advancer with more than one eligible target
    // (report rmt4jee2t-7zem).
    const advancingLevels = [];
    let hits = 0;
    for (const r of rows) {
      const text = String(r.special || '');
      // Scan for ALL occurrences (Cerebremancer puts both arcane and
      // manifesting markers on the same level — count each as one).
      const re = /\+\s*1\s*level\s+of\s+existing\s+(arcane|divine|manifesting|psionic)\s+(?:spellcasting|manifesting)?\s*class/gi;
      let m, perRow = 0;
      while ((m = re.exec(text)) !== null) {
        let t = m[1].toLowerCase();
        if (t === 'manifesting') t = 'psionic';
        types.add(t);
        perRow++;
      }
      // Increment hits once per row that had at least one match
      // (Cerebremancer L1 has TWO markers but advances each tracked
      // class by 1, not 2).
      if (perRow > 0) { hits++; advancingLevels.push(Number(r.level)); }
    }
    if (hits > 0) {
      return { types: [...types], levels: hits,
               advancingLevels: advancingLevels.filter(n => Number.isFinite(n)) };
    }
    const hard = getAdvancementSpec(className);
    if (hard && hard.advancesAllLevels) {
      // Subtract any "non-advancing levels" that fall at or below the
      // picked level. For Sand Shaper (nonAdvancingLevels: [1, 9]) at
      // level 5, effective advancement is 5 - 1 = 4 (only L1 has been
      // passed). At level 9, it's 9 - 2 = 7 (both L1 and L9 are
      // non-advancing).
      //
      // autoAdvanceLowerLevels DOES count toward effective — those
      // levels DO advance (just automatically to the lower of the
      // requiresStyles pair). For Ultimate Magus, every PrC level
      // contributes +1 caster level somewhere.
      let effective = level;
      const nonAdvancing = hard.nonAdvancingLevels || [];
      const autoLower = hard.autoAdvanceLowerLevels || [];
      for (const n of nonAdvancing) {
        if (n <= level) effective--;
      }
      if (effective <= 0) return null;
      const out = { types: hard.types.slice(), levels: effective };
      // choice: 'one' — the listed types are alternatives for ONE track, not
      // a track apiece. That is exactly what 'any' already is (one track, one
      // target, promoted to per-level once two are eligible), so it rides the
      // 'any' machinery and differs only in `oneOf`, which narrows who counts
      // as eligible (see advanceTypeMatches). A spec that already says 'any',
      // or names a single type, has nothing to narrow and is left alone.
      if (hard.choice === 'one' && out.types.length > 1
          && !out.types.includes('any')) {
        out.oneOf = out.types;
        out.types = ['any'];
      }
      // Computed for EVERY advancer now, not only the per-level ones: it is
      // just a list of which PrC levels advance, and the per-level allocation
      // UI needs it the moment a second eligible target shows up.
      const advancingLevels = [];
      for (let lv = 1; lv <= level; lv++) {
        if (nonAdvancing.includes(lv)) continue;
        advancingLevels.push(lv);
      }
      out.advancingLevels = advancingLevels;
      // Per-track schedule (`nonAdvancingLevelsByType`, Dragon #313's Mind Mage:
      // arcane at 1st, 3rd, 5th-10th; psionic at 2nd, 4th-10th). Each track
      // gets its OWN list in `advancingLevelsByType`, and everything that
      // credits a target reads it through advanceLevelsFor / typesAdvancingAt.
      // The two type-blind values stay, for readers that do not know types:
      //   advancingLevels  the UNION: the PrC levels at which ANY track
      //                    advances. It is a set of levels, not a credit, and
      //                    the per-level allocation needs a slot at each one
      //                    (a slot then offers only the tracks that advance
      //                    there).
      //   levels           the MAX of the per-track counts: it is a per-track
      //                    CREDIT (Mystic Theurge 5 gives each target +5), so
      //                    it must not exceed what any one track gets. The
      //                    union count (10 at Mind Mage 10) is a credit no
      //                    track ever receives; the max (8) is exact wherever
      //                    the tracks agree (2nd, 4th and up) and over by one
      //                    only on the trailing track at 1st and 3rd. It is
      //                    also what an OLDER sheet, which knows no per-type
      //                    lists, credits when it loads a save made here.
      // A one-of advancer (`oneOf`) is one track drawn from alternatives, so a
      // per-type schedule has nothing to attach to; none exists, and it is left
      // on the shared list.
      const byType = hard.nonAdvancingLevelsByType;
      if (byType && typeof byType === 'object' && !out.oneOf) {
        const perType = {};
        for (const t of out.types) {
          const skip = Array.isArray(byType[t]) ? byType[t] : [];
          perType[t] = advancingLevels.filter(lv => !skip.includes(lv));
        }
        const union = advancingLevels.filter(
          lv => out.types.some(t => perType[t].includes(lv)));
        if (!union.length) return null;
        out.advancingLevelsByType = perType;
        out.advancingLevels = union;
        out.levels = Math.max(...out.types.map(t => perType[t].length));
      }
      if (hard.perLevelChoice) {
        out.perLevelChoice = true;
        out.autoAdvanceLowerLevels = autoLower.filter(lv => lv <= level);
        out.requiresStyles = hard.requiresStyles || null;
        out.allowsMultiAdvance = !!hard.allowsMultiAdvance;
      }
      return out;
    }
    return null;
  }

  // How many levels an advancer gives the target it advances for `type`: its
  // own track's count when its tracks advance on different levels
  // (advancingLevelsByType, Dragon #313's Mind Mage), else the one count every
  // track shares. Every site that CREDITS a target reads this, never
  // `advancesLevels` directly.
  function advanceLevelsFor(e, type) {
    const lists = e && e.advancingLevelsByType;
    if (lists && Array.isArray(lists[type])) return lists[type].length;
    return (e && e.advancesLevels) || 0;
  }
  // The tracks an advancer advances at PrC level `prcLevel`: every track it
  // has, unless its tracks advance on different levels.
  function typesAdvancingAt(e, prcLevel) {
    const types = (e && e.advancesTypes) || [];
    const lists = e && e.advancingLevelsByType;
    if (!lists) return types;
    return types.filter(t => !Array.isArray(lists[t]) || lists[t].includes(prcLevel));
  }
  // May a per-level slot at `prcLevel` hold target `name`? Always, except on a
  // per-track schedule, where the target must be of a track that advances at
  // that level (a Mind Mage's 1st level advances the wizard, not the psion).
  // A name not in the pool is left to refreshAdvanceTargets, which drops it.
  function slotTargetAdvancesAt(e, prcLevel, name) {
    if (!e || !e.advancingLevelsByType) return true;
    const m = advanceTargetPool().find(x => x.className === name);
    const ts = m ? targetTypes(m) : null;
    if (!ts) return true;
    return typesAdvancingAt(e, prcLevel).some(want => advanceTypeMatches(e, want, ts));
  }

  // Pick the first matching class in pickedClasses for an advancer's
  // target type. 'any' matches the first class with spellcasting at
  // its native level (regardless of type).
  // Does a target cast at its own level now? A class with spell slots at its
  // class level (Spellthief 1 has none until 4th), a manifester, or casting that
  // is not a class. Advancer defaults prefer these (report rmwtq20h6-3t11).
  function canCastNow(e) {
    if (e.virtual) return true;
    if (!e.classId) return false;
    if ((targetTypes(e) || []).includes('psionic')) return true;
    return !!getSpellcastingDataAtLevel(e.classId, e.level);
  }
  function pickAdvanceTarget(typeStr, advancerEntry) {
    // Union — target either side, and the non-class casting sources after the
    // classes (a real class is the default pick when both exist). Targets that
    // cast now come first (canCastNow); the sort is stable.
    const pool = advanceTargetPool().map((e, i) => ({ e, i, now: canCastNow(e) ? 0 : 1 }))
      .sort((a, b) => a.now - b.now || a.i - b.i).map(x => x.e);
    for (const e of pool) {
      if (e === advancerEntry) continue;
      if (!e.classId && !e.virtual) continue;
      // A one-of advancer is 'any' restricted by TYPE, so it takes the type
      // comparison below rather than this has-spell-slots test — which a
      // manifester (no spells_per_day row) would fail outright.
      if (typeStr === 'any' && !advancerEntry.advancesOneOf) {
        if (e.virtual === 'panel' ? e.casterType === 'spellcasting'
            : getSpellcastingDataAtLevel(e.classId, e.level)) return e.className;
        continue;
      }
      // SPELLCASTING_TYPE may be a single string or an array (e.g.
      // Sha'ir = ['arcane', 'divine']). Normalize before comparison.
      const types = targetTypes(e);
      if (!types) continue;
      if (advanceTypeMatches(advancerEntry, typeStr, types)) return e.className;
    }
    return null;
  }

  // For a per-level-choice advancer entry (Ultimate Magus, …), build
  // `entry.advancementSlots` — one slot per advancingLevels entry. Each
  // slot's `targets` lists which base classes received +1 at that PrC
  // level. Defaults: when `requiresStyles` is set (UM: prepared +
  // spontaneous), seed targets with one of each style. Otherwise seed
  // with the first eligible target. Preserves any prior user picks for
  // slots whose prcLevel survives.
  function seedAdvancementSlots(entry) {
    if (!entry.perLevelChoice) return;
    const wantStyles = entry.requiresStyles || [];
    const types = entry.advancesTypes || ['any'];
    const autoLower = new Set(entry.autoAdvanceLowerLevels || []);
    const eligible = advanceTargetPool().filter(e => {   // union — both sides + non-class
      if (e === entry) return false;
      if (!e.classId && !e.virtual) return false;
      const ts = targetTypes(e);
      if (!ts) return false;
      // 'any' matches anything; specific type must be in the class's type list.
      return types.some(want => advanceTypeMatches(entry, want, ts));
    })
    // Default to a target that can cast NOW (report rmwtq20h6-3t11): Quall's
    // Walker in the Waste seeded Spellthief 1, which has no spells until 4th,
    // over a hand-added Cleric that casts. Still eligible, just not the default.
    // A stable sort, so the order among casters (classes before virtual) holds.
      .map((e, i) => ({ e, i, now: canCastNow(e) ? 0 : 1 }))
      .sort((a, b) => a.now - b.now || a.i - b.i)
      .map(x => x.e);
    // Pick a default target per CHOICE slot. For UM-style PrCs with
    // requiresStyles=['prepared','spontaneous'] and allowsMultiAdvance,
    // we default to advancing BOTH at each level (i.e. one prepared +
    // one spontaneous together). That's the standard build pattern;
    // the user can de-select to allocate manually.
    const defaultChoiceTargets = [];
    for (const wantStyle of wantStyles) {
      const match = eligible.find(e => getCasterStyle(e.className) === wantStyle);
      if (match) defaultChoiceTargets.push(match.className);
    }
    // No requiresStyles — this is a type-driven advancer (Mystic Theurge and
    // friends). Default ONE target PER TYPE, because such a PrC advances every
    // type it names at every level: a Mystic Theurge level advances an arcane
    // class AND a divine one, and seeding a single target would have silently
    // halved it. The old fallback took eligible[0] and stopped, which was
    // correct only for the single-type PrC this path used to serve.
    if (!wantStyles.length) {
      for (const want of types) {
        const match = eligible.find(e => {
          if (defaultChoiceTargets.includes(e.className)) return false;
          // targetTypes, not getClassType(name): a hand-added panel's type lives
          // on the pool member, and its "X (hand-added)" name is no class.
          const ts = targetTypes(e) || [];
          return advanceTypeMatches(entry, want, ts);
        });
        if (match) defaultChoiceTargets.push(match.className);
      }
    }
    if (!defaultChoiceTargets.length && eligible.length) {
      defaultChoiceTargets.push(eligible[0].className);
    }
    // Build/refresh slots. Preserve existing user picks for slot levels
    // that survive; seed defaults for newly-added ones. Slot `kind`
    // is 'auto-lower' for levels in autoAdvanceLowerLevels, else
    // 'choice'. Auto-lower slot targets are recomputed later by
    // resolveAutoLowerSlots(); seed them as empty.
    // A per-track schedule (Mind Mage) seeds each slot with only the defaults of
    // the tracks that advance at that level; on any other advancer this is the
    // full default list, as before.
    const defaultsAt = (lvl) =>
      defaultChoiceTargets.filter(n => slotTargetAdvancesAt(entry, lvl, n));
    const prev = new Map();
    for (const s of (entry.advancementSlots || [])) prev.set(s.prcLevel, s);
    entry.advancementSlots = entry.advancingLevels.map(lvl => {
      const isAuto = autoLower.has(lvl);
      const existing = prev.get(lvl);
      if (existing) {
        // Update kind on schema drift (e.g. autoAdvanceLowerLevels added).
        existing.kind = isAuto ? 'auto-lower' : 'choice';
        if (isAuto) {
          // Auto-lower slots get their targets recomputed. Preserve
          // the user's tiebreaker preference, if any.
          existing.targets = existing.targets || [];
        } else if (!existing.targets) {
          existing.targets = defaultsAt(lvl);
        } else if (entry.advancingLevelsByType) {
          // A pick of a track that does not advance here is not a pick the
          // book allows (a save from before the sheet read per-track
          // schedules put the psion in a Mind Mage's 1st-level slot).
          existing.targets = existing.targets.filter(
            n => slotTargetAdvancesAt(entry, lvl, n));
        }
        return existing;
      }
      return isAuto
        ? { prcLevel: lvl, kind: 'auto-lower', targets: [], tieBreaker: null }
        : { prcLevel: lvl, kind: 'choice',     targets: defaultsAt(lvl) };
    });
  }

  // For each auto-lower slot in an advancer entry, compute which class
  // (of the requiresStyles candidates) currently has the LOWER effective
  // spell level — that's the target for that slot. Walks slots in level
  // order because each auto-advance affects the running tally that
  // later slots see. Tie-break uses the slot's `tieBreaker` (user
  // preference) when set, otherwise falls back to the first eligible
  // class in pickedClasses order.
  function resolveAutoLowerSlots(entry) {
    if (!entry.perLevelChoice) return;
    if (!entry.advancementSlots) return;
    const wantStyles = entry.requiresStyles || [];
    if (!wantStyles.length) return;
    const styleClasses = wantStyles.map(s => {
      const match = classPool().find(e =>   // union — both sides
        e !== entry && getCasterStyle(e.className) === s);
      return match ? match.className : null;
    });
    if (styleClasses.some(c => !c)) return; // missing one — skip; warning surfaces in UI
    // Tally running advancement count per style-class, walking slots
    // in PrC level order.
    const running = Object.create(null);
    for (const cls of styleClasses) running[cls] = 0;
    // Tally NON-UM advancement contributions from other entries
    // (Mystic Theurge etc.) baseline. Union — advancers on both sides.
    for (const e of classPool()) {
      if (e === entry) continue;
      if (e.advancementSlots) {
        for (const s of e.advancementSlots) {
          for (const t of s.targets || []) {
            if (t in running) running[t]++;
          }
        }
      } else if (e.advancesTargets) {
        // advancesTargets is parallel to advancesTypes: target i is track i's.
        e.advancesTargets.forEach((t, i) => {
          if (t in running) running[t] += advanceLevelsFor(e, (e.advancesTypes || [])[i]);
        });
      }
    }
    // Add base class level so "effective spell level" comparison uses
    // the full sum (not just advancement contributions). Without this,
    // a Wizard 5 + Sorcerer 3 + UM build would treat both as "0
    // advancement" and auto-pick alphabetically rather than picking
    // the lower-base Sorcerer.
    for (const cls of styleClasses) {
      const base = classPool().find(e => e.className === cls);
      if (base) running[cls] += base.level;
    }
    // Walk slots; assign auto-lower targets.
    const sortedSlots = entry.advancementSlots
      .slice()
      .sort((a, b) => a.prcLevel - b.prcLevel);
    for (const slot of sortedSlots) {
      if (slot.kind === 'auto-lower') {
        // Find the minimum running value; collect ties.
        const min = Math.min(...styleClasses.map(c => running[c]));
        const tied = styleClasses.filter(c => running[c] === min);
        let target;
        if (tied.length === 1) {
          target = tied[0];
        } else if (slot.tieBreaker && tied.includes(slot.tieBreaker)) {
          target = slot.tieBreaker;
        } else {
          target = tied[0]; // deterministic fallback
        }
        slot.targets = [target];
        slot.tiedOptions = tied.length > 1 ? tied.slice() : null;
        running[target]++;
      } else if (slot.kind === 'choice') {
        for (const t of slot.targets || []) {
          if (t in running) running[t]++;
        }
      }
    }
  }

  // Resolve advancesTargets for an entry by re-running pickAdvanceTarget
  // for each type. Updates entry.advancesTargets in place. Skips types
  // already targeting an entry that still exists.
  // True when the player actually has a CHOICE to make for this advancer —
  // some type it advances has two or more eligible target classes. A single
  // Wizard leaves nothing to allocate, so nothing should be asked.
  function advancerIsAmbiguous(entry) {
    return (entry.advancesTypes || []).some(
      t => eligibleTargetsForType(entry, t).length >= 2);
  }

  // Idempotent, and called from BOTH the refresh path and the render path.
  // It has to be called from the render path because promotion during a class
  // apply happens AFTER the chip list has already been drawn — so the model
  // flipped to per-level while the UI still showed the single whole-PrC
  // picker, and the per-level rows appeared only on some later unrelated
  // re-render. A promotion the player cannot see is worse than none.
  function promoteAdvancerIfAmbiguous(entry) {
    if (entry.perLevelChoice) return false;
    if (!(entry.advancingLevels || []).length) return false;
    if (!advancerIsAmbiguous(entry)) return false;
    entry.perLevelChoice = true;
    entry.perLevelAuto = true;      // promoted here, not declared in the spec
    seedAdvancementSlots(entry);
    // The whole-PrC pick the player had becomes every slot's pick. Seeding
    // alone took the defaults, so a second target appearing (a new class, or a
    // hand-added panel once it exists after a load) moved the advancement.
    const carried = (entry.advancesTargets || []).filter(Boolean);
    if (carried.length) {
      for (const s of entry.advancementSlots || []) {
        // Only the picks of tracks that advance at this level (all of them,
        // except on a per-track schedule).
        if (s.kind === 'choice') {
          s.targets = carried.filter(n => slotTargetAdvancesAt(entry, s.prcLevel, n));
        }
      }
    }
    return true;
  }

  function refreshAdvanceTargets(entry) {
    if (!entry.advancesTypes || !entry.advancesTypes.length) return;
    // Promote a classic advancer to per-level allocation once the character
    // has more than one valid target (report rmt4jee2t-7zem). RAW, the choice
    // of which class a "+1 level of existing X class" advances is made at each
    // level and MAY differ between them — a Mystic Theurge 5 can put three
    // levels into Wizard and two into Sorcerer. The single whole-PrC picker
    // could not express that.
    //
    // Promotion is one-way. If the second target is later removed the slots
    // stay, each showing one option: still correct, just no longer a choice.
    // Demoting would mean discarding the player's per-level allocation the
    // moment they retrained a class, which is a worse trade than a slightly
    // redundant UI.
    promoteAdvancerIfAmbiguous(entry);
    // Per-level entries manage their own slots via seedAdvancementSlots
    // and the UI. Refresh slot targets here too so removed classes drop
    // out and new candidates can be auto-picked.
    // A kept target must still be in the pool (virtual casters included) AND
    // still be of a type this advancer takes: a hand-added panel can be
    // re-typed (its Casting Type select), and a divine advancer must then let
    // go of a panel now marked arcane.
    // A target that is dormant is kept too: the player chose it, and it is theirs again when
    // the class wakes. Its levels advance nothing meanwhile (it is not in the pool).
    const stillEligible = (name, types) => advanceTargetPool().some(e =>
      e.className.toLowerCase() === name.toLowerCase()
      && types.some(want => advanceTypeMatches(entry, want, targetTypes(e) || [])))
      || dormantHeld().some(e => e.className.toLowerCase() === name.toLowerCase()
        && types.some(want => advanceTypeMatches(entry, want, targetTypes(e) || [])));
    if (entry.perLevelChoice) {
      for (const slot of (entry.advancementSlots || [])) {
        const had = (slot.targets || []).length;
        // Eligible for a track that advances at THIS level: every track, except
        // on a per-track schedule (typesAdvancingAt).
        slot.targets = (slot.targets || [])
          .filter(t => t && stillEligible(t, typesAdvancingAt(entry, slot.prcLevel)));
        // A choice slot emptied HERE lost its target (the class was removed, the
        // panel re-typed): it takes the default again, as a new slot would
        // (seedAdvancementSlots fills a slot with no `targets`). One the player
        // emptied by hand was already empty, so it stays as they left it.
        if (had && !slot.targets.length && slot.kind === 'choice') slot.targets = undefined;
      }
      // Re-seed any slots emptied by class removal.
      seedAdvancementSlots(entry);
      return;
    }
    const oldTargets = entry.advancesTargets || [];
    const next = [];
    for (let i = 0; i < entry.advancesTypes.length; i++) {
      const t = entry.advancesTypes[i];
      const old = oldTargets[i];
      if (old && stillEligible(old, [t])) {
        next.push(old);
        continue;
      }
      const fresh = pickAdvanceTarget(t, entry);
      if (fresh) next.push(fresh);
      else next.push(null); // no match available; leave slot empty
    }
    entry.advancesTargets = next;
  }

  // Compute the effective spell-class level for a given base entry
  // (its native level + sum of advancers pointing at it). Capped at 20
  // to avoid querying epic-level rows that aren't in the DB.
  //
  // Two advancement shapes are honored:
  //
  //   1. `e.advancesTargets` (list of N target class names) +
  //      `e.advancesLevels` (int). The advancer's full advancesLevels
  //      bonus is added to each target in the list. Used for the
  //      classic "advances +1 of existing X class at every PrC level"
  //      shape (Mystic Theurge, Archmage, Loremaster, Eldritch Knight,
  //      Durthan, Sand Shaper, etc.).
  //
  //   2. `e.advancementSlots` (array of { prcLevel: int, targets: [..] }).
  //      Each slot represents one non-skip PrC level and lists which
  //      base classes received +1 at that level. Used for per-level
  //      allocation PrCs (Ultimate Magus: at each non-skip level,
  //      the player picks prepared, spontaneous, or both).
  //
  // A given advancer entry uses ONE shape, not both. perLevelChoice PrCs
  // populate advancementSlots; everything else populates advancesTargets.
  function effectiveSpellLevel(target) {
    let bonus = 0;
    for (const e of classPool()) {   // union — advancers on both sides
      if (e === target) continue;
      // Shape 2: per-level slots.
      if (e.advancementSlots && e.advancementSlots.length) {
        for (const slot of e.advancementSlots) {
          if (!slot || !slot.targets) continue;
          for (const tgt of slot.targets) {
            if (tgt && tgt.toLowerCase() === target.className.toLowerCase()) {
              bonus++;
            }
          }
        }
        continue;  // Don't also count advancesTargets for this entry.
      }
      // Shape 1: classic all-at-once. advancesTargets is parallel to
      // advancesTypes, and each target takes ITS track's count (a Mind Mage 5
      // gives the wizard +3 and the psion +3, not +5 each).
      if (!e.advancesTargets || !e.advancesTargets.length) continue;
      e.advancesTargets.forEach((tgt, i) => {
        if (tgt && tgt.toLowerCase() === target.className.toLowerCase()) {
          bonus += advanceLevelsFor(e, (e.advancesTypes || [])[i]);
        }
      });
    }
    // A racial or monster-class casting source that stacks with this class
    // (castingSources) adds its levels to the real class's.
    const stacked = target.virtual ? 0 : stackedCasterLevels(target.className);
    return Math.min(20, target.level + bonus + stacked);
  }

  // ---- cross-class caster level (DB `caster_level_rule`) --------------------
  //
  // Most spellcasting PrCs advance an existing class, which effectiveSpellLevel
  // above already handles. Six define caster level as ARITHMETIC OVER OTHER
  // CLASSES instead, and the sheet used to seed the panel with the PrC's own
  // level — so a Bard 8 / Sublime Chord 5 showed CL 5 instead of 13, and the
  // number had to be typed in by hand every time.
  //
  // The formula is DATA (`caster_level_rule`, stamped by normalize_schema from
  // `_caster_level_rules_data.py`), so this reads a rule rather than carrying
  // its own table of PrCs.
  //
  //   half_of_all_other  self + floor(sum of qualifying others / 2)
  //   full_of_one_other  self + the highest qualifying other
  //   full_of_base       this class's levels are added to the highest casting
  //                      class's CL, because it has no spells or panel of its
  //                      own. See applyCrossClassCasterLevels.
  //
  // `full_of_one_other` is "chosen" in the book; taking the HIGHEST is Ryan's
  // policy (2026-08-29) — there is no legitimate reason to pick a lower one.
  //
  // ⚠ counts === 'class_levels' MUST COUNT ADVANCER PrC LEVELS. Ur-Priest's
  // "levels in other spellcasting classes" is class levels by RAW, and an
  // advancing PrC is a spellcasting class under that reading: Wizard 5 /
  // Loremaster 5 / Ur-Priest 10 halves TEN, not five. Counting only base
  // casting classes silently undercounts by half of every advancer level held.
  //
  // ⚠ counts === 'caster_levels' MUST NOT. An advancer's contribution is
  // already inside the caster level of the class it advances, so adding it
  // again double-counts. That asymmetry is the whole reason the two modes are
  // separate fields rather than one.
  function classTypeMatches(className, want) {
    const t = getClassType(className);
    return Array.isArray(t) ? t.includes(want) : t === want;
  }

  // Is this entry a spellcasting-advancement PrC (Mystic Theurge et al.)?
  function isSpellAdvancer(e) {
    return !!((e.advancesTargets && e.advancesTargets.length) ||
              (e.advancementSlots && e.advancementSlots.length));
  }

  // Every Sublime Chord total in the build.
  //
  // Needed because a Sublime Chord does not merely set its OWN caster level —
  // CArc p.87 sets the CL of every other arcane class the character has to the
  // same number. So any rule that counts other classes' CASTER LEVELS has to
  // read the post-override value, and that makes the evaluation ORDER
  // load-bearing: Sublime Chord settles first, everyone else reads the result.
  //
  // Computed directly rather than by recursing into crossClassCasterLevel,
  // which would be circular — the SC total is derived FROM the other arcane
  // classes it then overrides.
  function sublimeChordTotals() {
    const out = [];
    for (const e of classPool()) {
      if (!e.classId || !e.className) continue;
      if (!/sublime chord/i.test(e.className)) continue;
      let best = 0;
      for (const o of classPool()) {
        if (o === e || !o.classId || !o.className) continue;
        if (/sublime chord/i.test(o.className)) continue;
        if (!classTypeMatches(o.className, 'arcane')) continue;
        const sc = getSpellcastingDataAtLevel(o.classId, o.level);
        // An advancer's contribution already sits inside the caster level of
        // the class it advances; counting it too would double it.
        if (!sc) continue;
        best = Math.max(best, effectiveSpellLevel(o));
      }
      out.push(effectiveSpellLevel(e) + best);
    }
    return out;
  }

  // The modes this reader knows (DB `caster_level_rule.mode`, 2026-12-08). An
  // unknown mode returns null, so the panel keeps its class-level seed. Until
  // 2026-12-08 the final `else` below read EVERY non-half mode as
  // full_of_one_other, so a mode added to the DB first would have added another
  // class's whole level to this one's (a Paladin 8 / Wizard 5 at CL 13).
  const CL_RULE_MODES = new Set(['half_of_all_other', 'full_of_one_other',
    'full_of_all_other', 'full_of_base', 'scaled_self']);

  // A class's OWN caster level, for a rule that counts other classes' CASTER
  // levels: its effective level, or its own scaled_self formula (a Hexblade 8
  // casts at 4, so a Knight of the Weave or a Green Star Adept adds 4, not 8).
  // Only scaled_self is applied here: a cross-class rule of the other class's
  // would make this recursive.
  function ownCasterLevel(e) {
    const eff = effectiveSpellLevel(e);
    const r = getCasterLevelRule(e.className);
    if (!r || r.mode !== 'scaled_self') return eff;
    const s = scaledSelfCasterLevel(eff, r);
    return s == null ? 0 : s;
  }

  // scaled_self: floor(effective level x factor), from min_level up ("Through 3rd
  // level, a paladin has no caster level", players_handbook_premium_edition.txt
  // L5231-5232). Rounded down (PHB L44490-44491). null below min_level.
  function scaledSelfCasterLevel(self, rule) {
    const factor = Number(rule.factor);
    if (!(factor > 0)) return null;
    if (rule.min_level && self < rule.min_level) return null;
    return Math.floor(self * factor);
  }

  function crossClassCasterLevel(target, rule, useAlt) {
    if (!target || !rule || !rule.mode) return null;
    if (!CL_RULE_MODES.has(rule.mode)) return null;
    if (rule.mode === 'scaled_self') {
      // Paladin / Ranger / Hexblade / Spellthief (x 0.5 from 4th), Beholder Mage
      // (x 2). The effective level, so a Stalker of Kharash's levels advancing a
      // ranger give "one-half the sum of his ranger levels and his stalker
      // levels" (book_of_exalted_deeds_oef.txt L7923-7924) with no rule of its own.
      const eff = effectiveSpellLevel(target) || target.level || 0;
      const total = scaledSelfCasterLevel(eff, rule);
      return total == null ? null : { total, parts: [], counts: null, self: eff };
    }
    const counts = (useAlt && rule.counts_alt) ? rule.counts_alt : rule.counts;
    const arcaneOnly = rule.scope === 'arcane';
    // scope 'named': only these classes count, by class level, whether or not
    // they still cast (a blighter's druid levels; Nentyar Hunter's cleric or
    // druid levels, or half its ranger levels).
    const named = rule.scope === 'named';
    const namedFull = new Set((rule.classes || []).map(c => String(c).toLowerCase()));
    const namedHalf = new Set((rule.classes_half || []).map(c => String(c).toLowerCase()));
    // ⚠ SELF IS THE EFFECTIVE LEVEL, NOT THE CLASS LEVEL.
    //
    // These PrCs can themselves be advanced by another PrC, and when they are,
    // the advanced level is the one the rule means. Uta is the worked example:
    // Ur-Priest 2 with a Mystic Theurge 8 whose divine half advances the
    // ur-priest is an ur-priest of CASTER LEVEL 10, and it is that 10 the "add
    // the character's ur-priest levels to..." clause starts from. Reading the
    // raw 2 here understated her by eight levels.
    const self = effectiveSpellLevel(target) || target.level || 0;
    const parts = [];
    // Not applied when the TARGET is the sublime chord: it is the source of the
    // override, so feeding its own result back in would be circular.
    const scTotals = /sublime chord/i.test(target.className || '')
      ? [] : sublimeChordTotals();
    const scMax = scTotals.length ? Math.max.apply(null, scTotals) : 0;

    for (const e of classPool()) {
      if (e === target || !e.classId) continue;
      if (named) {
        const nm = String(e.className || '').toLowerCase();
        const half = !namedFull.has(nm) && namedHalf.has(nm);
        if (!namedFull.has(nm) && !half) continue;
        const n = half ? Math.floor((e.level || 0) / 2) : (e.level || 0);
        if (n > 0) parts.push({ name: e.className, n, half, lv: e.level || 0 });
        continue;
      }
      const isAdvancer = isSpellAdvancer(e);
      const sc = getSpellcastingDataAtLevel(e.classId, e.level);
      if (!sc && !isAdvancer) continue;                 // not a casting class
      if (arcaneOnly && !classTypeMatches(e.className, 'arcane')) continue;

      let n;
      if (counts === 'caster_levels') {
        if (isAdvancer && !sc) continue;                // already counted
        n = ownCasterLevel(e);
        // A sublime chord in the build raises every OTHER arcane class to its
        // own caster level, so that — not the class's own progression — is the
        // caster level this rule must count.
        //
        // ⚠ KNOWN RAW CONSEQUENCE, not a bug: because the override applies to
        // every arcane class regardless of level, a one-level dip into Wizard
        // and another into Sorcerer each arrive at the sublime chord's full
        // caster level and each contribute it in full to a half-of-all-other
        // sum. Two throwaway levels can therefore add more to an ur-priest's
        // caster level than the classes they came from could ever justify.
        // The rules say what they say; the sheet computes them faithfully
        // rather than quietly capping it. (Ryan, 2026-09-01.)
        if (scMax && classTypeMatches(e.className, 'arcane')) n = Math.max(n, scMax);
      } else {
        n = e.level || 0;                               // advancers count here
      }
      if (n > 0) parts.push({ name: e.className, n });
    }

    if (!parts.length) return { total: self, parts, note: 'no other casting classes' };

    let total;
    if (rule.mode === 'half_of_all_other') {
      const sum = parts.reduce((s, p) => s + p.n, 0);
      total = self + Math.floor(sum / 2);
    } else if (rule.mode === 'full_of_all_other') {
      // Knight of the Weave: "plus any other arcane caster levels you may have"
      // (champions_of_valor.txt L10346-10348). Summed, not halved.
      total = self + parts.reduce((s, p) => s + p.n, 0);
    } else {
      // full_of_one_other / full_of_base (unknown modes returned null above).
      const best = parts.reduce((a, b) => (b.n > a.n ? b : a));
      total = self + best.n;
      parts.length = 0;
      parts.push(best);                                  // only the winner counts
    }
    return { total: Math.max(self, total), parts, counts };
  }

  // A one-line "why" for the panel, so a derived CL is auditable instead of a
  // bare integer the player has to trust.
  function casterLevelDerivation(target, rule, calc, useAlt) {
    if (!calc || !rule) return '';
    if (rule.mode === 'scaled_self') {
      const f = Number(rule.factor);
      const how = f === 0.5 ? '× ½' : `× ${f}`;
      return `${target.className} ${calc.self} ${how} = ${calc.total}`;
    }
    const unit = calc.counts === 'caster_levels' ? 'CL' : 'lv';
    const bits = calc.parts.map(p => p.half
      ? `½ ${p.name} ${p.lv}${unit}`
      : `${p.name} ${p.n}${unit}`).join(' + ');
    if (!calc.parts.length) return `${target.className} ${target.level} (no other casting classes)`;
    const how = rule.mode === 'half_of_all_other'
      ? `+ ½(${bits})`
      : `+ ${bits}`;
    const alt = useAlt ? ' [RAI: caster levels]' : '';
    return `${target.className} ${target.level} ${how} = ${calc.total}${alt}`;
  }

  // ============================================================
  // Maneuver-advancement pillar (Tome of Battle)
  //
  // ToB PrCs (Ruby Knight Vindicator, Jade Phoenix Mage, Master of Nine)
  // advance initiator level. Their metadata lives entirely in the
  // registry (`getManeuverAdvancementSpec` → DB `maneuver_advancement`
  // or `_FALLBACK_MANEUVER_ADVANCERS`); effectiveInitiatorLevel reads it
  // directly, so — unlike the spell pillar — there is NO per-entry
  // target/level stamping to keep in sync or round-trip. Each advancer
  // adds its FULL level to EVERY martial-adept class's IL (all-target;
  // see effectiveInitiatorLevel for the rule), and refreshAllManeuverTabs
  // writes each panel's computed IL into its `.tom-init-level` field.
  //
  // A homebrew ToB PrC just needs a `maneuver_advancement` registry entry
  // to participate — no other wiring. (The spec's `advancing_levels` is
  // the maneuvers-KNOWN gain schedule, available to a future maneuver-
  // picker via the same accessor; it is NOT an IL schedule.)
  // ============================================================

  // Initiator level for an applied martial-adept class, per Tome of
  // Battle p.39. IL is computed PER martial-adept class (this is called
  // once per target, and refreshAllManeuverTabs writes each result into
  // its own panel), so a Crusader 7 / Swordsage 5 shows IL 9 on the
  // crusader panel and IL 8 on the swordsage panel.
  //
  //   IL = levels in THIS class
  //      + FULL levels of EVERY ToB maneuver-advancer PrC (RKV / JPM /
  //        MoN). Each one's Chapter 5 text reads "add your full <PrC>
  //        levels to your initiator level" — unqualified, so the boost
  //        applies to EVERY martial-adept class's IL, not just the one
  //        entered with (confirmed all-target with Ryan, 2026-06-07).
  //        The PrC's even/odd `advancing_levels` is the maneuvers-KNOWN
  //        schedule, NOT an IL schedule — so IL takes the whole class
  //        level and isn't gated by it (a lone RKV 1, whose first
  //        maneuver isn't until level 2, still adds its full +1).
  //      + 1/2 of ALL other character levels (other base classes, other
  //        martial-adept classes, non-advancing PrC levels, racial HD),
  //        rounded down.
  //
  // Worked examples (ToB p.39): Crusader 7 / Swordsage 5 → crusader IL
  //   7 + floor(5/2) = 9, swordsage 5 + floor(7/2) = 8. Crusader 5 /
  //   Swordsage 5 / MoN 2 → both 5 + MoN 2 (full) + floor(5/2) = 9.
  //
  // (The "no martial-adept levels → IL = 1/2 character level" clause is
  // for feat-granted maneuvers with no class panel, so it has no UI
  // surface here.) Capped at 20 to match the IL table ceiling.
  function effectiveInitiatorLevel(target) {
    // Every recognized ToB maneuver-advancer adds its FULL level to this
    // (and every) martial-adept IL. Detect by registry membership, not
    // by the per-level advancing schedule, so the schedule never gates
    // the IL contribution.
    let advBonus = 0;
    for (const e of classPool()) {   // union — ToB advancers on both sides
      // A custom class is never an advancer (its levels count as other levels),
      // whatever the DB has since gained under its name.
      if (e === target || e.custom) continue;
      if (getManeuverAdvancementSpec(e.className)) {
        advBonus += (e.level || 0);
      }
    }
    // Half-value contribution from every other character level — i.e. all
    // picked levels except this class's own and the full-counted advancer
    // PrC levels above. Gestalt character level is max(ΣA, ΣB), NOT the sum
    // of both tracks (the sides are parallel), so use totalCharacterLevel().
    const totalLevel = totalCharacterLevel();
    const otherLevels = Math.max(0, totalLevel - target.level - advBonus);
    const il = target.level + advBonus + Math.floor(otherLevels / 2);
    return Math.min(20, il);
  }

  // After every apply/remove: refresh each non-advancer's spells tab to
  // reflect the current effective level. Advancer entries with no
  // spellcasting data of their own (Eldritch Knight, Mystic Theurge,
  // …) don't get tabs themselves.
  function refreshAllSpellTabs() {
    // Union throughout — advancers and casters on BOTH gestalt sides
    // participate (track-agnostic advancement).
    for (const e of classPool()) refreshAdvanceTargets(e);
    for (const e of classPool()) refreshInvocationAdvanceTarget(e);
    for (const e of classPool()) refreshMysteryAdvanceTarget(e);
    for (const e of classPool()) refreshMeldshapingAdvanceTarget(e);
    // After targets settle, resolve auto-lower slots (UM L1/4/7) using
    // the current state. This must come AFTER refreshAdvanceTargets
    // because slot targets are recomputed there for per-level entries.
    for (const e of classPool()) {
      if (e.perLevelChoice) resolveAutoLowerSlots(e);
    }
    for (const target of classPool()) {
      if (!target.classId) continue;
      const effLvl = effectiveSpellLevel(target);
      const sc = getSpellcastingDataAtLevel(target.classId, effLvl);
      if (!sc) { retireClassPanelWithoutSpells(target, effLvl); continue; }
      const offset = getSpellLevelOffset(target.className, sc.spd.length);
      const panel = upsertSpellcastingPanel(target.className, effLvl, sc, offset);
      panel?.querySelector('.sc-no-spells-note')?.remove();
    }
    // Refresh each applied ToB base class's maneuver panel IL.
    refreshAllManeuverTabs();
    // Same for the invocation + mystery + psionic + meldshaping pillars.
    refreshAllInvocationTabs();
    refreshAllMysteryTabs();
    refreshAllPsionicTabs();
    refreshAllMeldshaping();

    // Re-fire class-spell-additions (Sand Shaper's Desert Insight, etc.)
    // for every applied class that has a CATALOG entry. Needed for the
    // case where the freebies' target panel's max-castable level moves
    // UP after the granting class was first applied — e.g. a Sand
    // Shaper 1 / Wizard 4 player levels the wizard to 5, unlocking L3
    // spells on the wizard panel. Without this pass the L3 Desert
    // Insight spells (control sand, haboob, etc.) never get added
    // because applyClassSpellAdditions only fires on apply / re-apply
    // of the granting class itself.
    //
    // The function is idempotent — applyFeaturesToPanel dedupes by
    // spell name within each level — so this is safe to call on every
    // spell-tab refresh. Filtered to CATALOG-listed classes so the
    // overhead is zero for characters without one of these classes.
    if (typeof ClassSpellAdditions !== 'undefined') {
      for (const e of classPool()) {
        if (!e.className) continue;
        if (!ClassSpellAdditions.getFeatures(e.className).length) continue;
        applyClassSpellAdditions(e);
      }
    }
    // Casting that is not a class (monster-class casts-as, racial, hand-added).
    refreshVirtualCasters();
    applyCrossClassCasterLevels();
  }

  // A class's own spellcasting panel once the class has NO spells at its
  // effective level (report rmwtq20h6-3t11, Quall: an advancer gave Spellthief 1
  // a panel at CL 4, the player moved the advancement elsewhere, and the panel
  // stayed at CL 4 forever, since nothing ever looked at it again). Ryan's
  // ruling (2026-11-26): remove it if untouched; if it holds what the player
  // typed, keep it and say why it has no spells. Removing is what removeClass
  // does with the same panel, so an untouched one loses nothing.
  function retireClassPanelWithoutSpells(target, effLvl) {
    const p = findExistingCasterPanel('spellcasting', target.className);
    if (!p || p.dataset.fromRace || p.dataset.fromCastsAs) return;
    if (getClassType(target.className) == null) return;   // not a casting class
    if (!panelHoldsPlayerEntries(p)) {
      if (typeof Spells?.removeCaster === 'function') {
        Spells.removeCaster(p.id.replace(/^caster-/, ''));
      }
      return;
    }
    let note = p.querySelector('.sc-no-spells-note');
    if (!note) {
      note = document.createElement('div');
      note.className = 'sc-no-spells-note derived-note';
      const anchor = p.querySelector('.spell-header');
      if (anchor) anchor.insertAdjacentElement('beforebegin', note);
      else p.prepend(note);
    }
    note.textContent = `${target.className} has no spells at its effective level `
      + `(${effLvl}); this tab is kept because it holds entries you made.`;
  }
  // What a player puts in a spellcasting panel: spells known (not a class's
  // granted freebies), prepared spells, extra slots, uses, domains, conditional
  // notes. The per-day / known COUNTS and bonus slots are derived, never this.
  function panelHoldsPlayerEntries(p) {
    const has = (sel, test) => [...p.querySelectorAll(sel)].some(test);
    return has('.sc-known-row', r => r.dataset.freebie !== '1'
                 && (r.querySelector('.sc-known-name')?.value || '').trim())
      || has('.sc-prepared-row', r => !!r.dataset.base)
      || has('.sc-extra', i => (parseInt(i.value, 10) || 0) > 0)
      || has('.sc-used', i => (parseInt(i.value, 10) || 0) > 0)
      || has('.sc-domain-name', i => !!(i.value || '').trim())
      || !!(p.querySelector('.sc-conditional')?.value || '').trim();
  }

  // The cross-class caster-level overrides, for all six rule-bearing PrCs.
  //
  // ⚠ THIS REPLACED TWO HARDCODED FUNCTIONS (2026-09-01, reports rmt7r0yt6 and
  // rmt7r19zf), and the reason is the drift this project keeps paying for:
  // there were TWO implementations of one concept. `crossClassCasterLevel`
  // (rule-driven, reads the DB's `caster_level_rule`) seeds a panel when the
  // class is applied. A separate hardcoded `urPriestCasterLevel` /
  // `applySublimeChordCasterLevel` pair then ran on every later refresh — and
  // they disagreed, so the correct seeded value was silently overwritten by
  // the wrong one the next time ANY class was applied or removed.
  //
  // They disagreed because the legacy pair counted raw CLASS LEVELS of things
  // that carry their own spellcasting table, which drops ADVANCER PrCs
  // entirely. The rule says the opposite — `counts_include_advancer_prcs:
  // true` — and the comment on crossClassCasterLevel already spelled it out
  // ("Wizard 5 / Loremaster 5 / Ur-Priest 10 halves TEN, not five"). Measured
  // on Uta (Bard 4 / Ur-Priest 2 / Mystic Theurge 8 / Sublime Chord 1): the
  // legacy pair produced Bard 5 / Ur-Priest 4 / Sublime Chord 5, because it
  // could not see the Mystic Theurge 8 advancing her Bard.
  //
  // Sublime Chord keeps a propagation step the generic rule cannot express:
  // CArc p.87 sets the CL "for her sublime chord spells, AS WELL AS FOR SPELLS
  // SHE GAINS FROM ANY OTHER ARCANE SPELLCASTING CLASS" — so its total is
  // written to every arcane panel, not just its own.
  //
  // ⚠ OPEN RULES QUESTION, awaiting Ryan — Sublime Chord's `counts` value.
  // The DB rule says `class_levels`, and the printed text agrees on its face:
  // "her level in one chosen arcane spellcasting class she belonged to before
  // adding this prestige class." On Uta that is Bard 4, giving CL 5. But her
  // Bard is advanced by Mystic Theurge 8, and her sheet has carried a
  // hand-typed 13 — which is 1 + the Bard's EFFECTIVE caster level of 12, i.e.
  // `caster_levels`, not `class_levels`. Both readings are defensible and they
  // differ by eight caster levels, so this stays as the DB prints it until he
  // rules. Do NOT "fix" it to match the hand-typed value: that would be
  // reading a table ruling back into the rule as though the book said it.
  // Restore the RAW/RAI toggle on a panel built from a SAVE.
  //
  // The control is part of upsertSpellcastingPanel's markup, so it exists only
  // when the class was applied this session. Load a character and the checkbox
  // is simply absent — leaving the ruling unreachable AND unreadable, which is
  // how Uta's Ur-Priest reverted from her RAI 23 to the RAW 21 on every load
  // with no visible control to explain it.
  //
  // The saved value's one home stays `casters[].clCountsAlt` in the caster
  // blob; spells.js stamps it onto the panel and this reads it back. Nothing
  // is written to a second place.
  function ensureCasterLevelAltControl(panel, entry, rule) {
    if (!panel || !rule || !rule.counts_alt) return;
    // Sync the model from the saved flag once, before the first computation.
    if (entry.clCountsAlt === undefined) {
      entry.clCountsAlt = panel.dataset.clCountsAlt === '1';
    }
    let box = panel.querySelector('.sc-cl-alt');
    if (!box) {
      const clEl = panel.querySelector('.sc-caster-level');
      if (!clEl || !clEl.parentNode) return;
      const wrap = document.createElement('label');
      wrap.className = 'sc-cl-alt-wrap';
      // The visible token is just "RAI" — the full sentence lives in the
      // tooltip. This is a once-per-character switch and the field it sits in
      // is 140px wide, so rendering the whole label cost three wrapped lines
      // of vertical space in a panel that is read constantly (Ryan, 2026-09-01).
      // The CSS lifts it onto the "Caster Level" caption row, so it costs no
      // height at all.
      const label = rule.counts_alt_label || 'Count caster levels instead (RAI)';
      wrap.title = label + (rule.counts_alt_note ? ' — ' + rule.counts_alt_note : '');
      box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'sc-cl-alt';
      const tag = document.createElement('span');
      tag.textContent = 'RAI';
      wrap.appendChild(box);
      wrap.appendChild(tag);
      clEl.parentNode.appendChild(wrap);
      // Same handler spells.js wires on the freshly-built panel: push the
      // ruling onto the class entry and let the normal recalc re-derive,
      // rather than writing a number here.
      box.addEventListener('change', () => {
        setCasterLevelCountsAltInternal(panel.dataset.casterName || entry.className,
                                        box.checked);
        // ⚠ recalcAll alone is NOT enough and this is the third time today the
        // same shape has bitten: nothing on the recalc path re-derives caster
        // level, so the toggle flipped the model and the panel kept showing
        // the old number. Recompute explicitly, then recalc for everything
        // downstream of the new CL.
        applyCrossClassCasterLevels();
        if (typeof recalcAll === 'function') recalcAll();
      });
    }
    if (box.checked !== !!entry.clCountsAlt) box.checked = !!entry.clCountsAlt;
  }

  function setCasterLevelCountsAltInternal(className, on) {
    const e = classPool().find(x => x.className === className);
    if (!e) return false;
    e.clCountsAlt = !!on;
    return true;
  }

  function applyCrossClassCasterLevels() {
    // Two passes, deliberately: every PrC's own panel first, so the Sublime
    // Chord propagation below writes over SETTLED values rather than racing
    // whichever order classPool happens to be in.
    const scTotals = [];
    const settled = new Map();     // entry -> the caster level just written for it
    let stackLevels = 0;
    for (const e of classPool()) {
      if (!e.classId || !e.className) continue;
      const rule = getCasterLevelRule(e.className);
      if (!rule) continue;
      // full_of_base (Hierophant) has no spells and so no panel of its own. Its
      // levels go onto the base class, in the pass below.
      if (rule.mode === 'full_of_base') {
        stackLevels += e.level || 0;
        continue;
      }
      // Restore the ruling BEFORE computing with it — otherwise the first
      // post-load pass computes under RAW and writes that over the saved RAI
      // value, which is the bug this whole block exists to stop.
      ensureCasterLevelAltControl(
        findExistingCasterPanel('spellcasting', e.className), e, rule);
      const calc = crossClassCasterLevel(
        e, rule, !!(rule.counts_alt && e.clCountsAlt));
      if (!calc || calc.total == null) continue;
      writeCasterLevel(e.className, calc.total);
      settled.set(e, calc.total);
      if (/sublime chord/i.test(e.className)) scTotals.push(calc.total);
    }
    for (const total of scTotals) {
      for (const e of classPool()) {
        if (!e.classId || !e.className) continue;
        if (/sublime chord/i.test(e.className)) continue;     // already written
        if (!classTypeMatches(e.className, 'arcane')) continue; // divine untouched
        writeCasterLevel(e.className, total);
        settled.set(e, total);
      }
    }
    if (stackLevels) {
      // "Levels in the hierophant prestige class, even though they do not advance
      // spell progression in the character's base class, still stack with the
      // character's base spellcasting levels to determine caster level" (DMG). So
      // this writes the caster level and never a slot count: Cleric 5 /
      // Contemplative 5 / Hierophant 2 casts at 12 with a 10th-level cleric's
      // slots. The book says "base class" in the singular, so one class gets it,
      // the highest, which is Ryan's policy for the same choice in
      // full_of_one_other (2026-08-29). Computed from the settled values, never
      // read from the field, or every refresh would add the levels again.
      let best = null;
      let bestCL = 0;
      for (const e of classPool()) {
        if (!e.classId || !e.className) continue;
        if (!getSpellcastingDataAtLevel(e.classId, e.level)) continue;
        const cl = settled.has(e) ? settled.get(e) : effectiveSpellLevel(e);
        if (cl > bestCL) { best = e; bestCL = cl; }
      }
      if (best) writeCasterLevel(best.className, bestCL + stackLevels);
    }
  }

  function writeCasterLevel(className, total) {
    const panel = findExistingCasterPanel('spellcasting', className);
    const clEl = panel && panel.querySelector('.sc-caster-level');
    if (!clEl) return;
    if (clEl.value !== String(total)) {
      clEl.value = String(total);
      clEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  // (The legacy hardcoded `urPriestCasterLevel` / `sublimeChordStackTarget` /
  // `applySublimeChordCasterLevel` trio lived here until 2026-09-01. They were
  // a second implementation of applyCrossClassCasterLevels' job that ignored
  // advancer PrCs and silently overwrote the rule-driven value on every class
  // apply. Deleted rather than kept in parallel — see that function.)

  // ============================================================
  // Invocation-advancement pillar (Warlock-style)
  //
  // Parallel to the spell + maneuver pillars but tracks the
  // invocation-pillar progression of a base invocation-using class
  // (Warlock today; Dragonfire Adept once extracted). Eldritch
  // Disciple / Eldritch Theurge / Demonbinder all advance this pillar.
  //
  // Eldritch Theurge is a DUAL-pillar PrC — it advances both arcane
  // spellcasting AND invocations at every PrC level. The two pillars
  // are tracked on the entry independently (entry.advancesLevels for
  // the spell side, entry.invocationAdvancesLevels for the invocation
  // side) so that future UI / lookup-modal / chip-display consumers
  // can surface both.
  //
  // refreshAllInvocationTabs pushes effectiveInvocationLevel into the
  // panel's Caster Level and re-derives Invocations Known + Highest
  // Grade at that level. The chip-list display also surfaces
  // "(advances invocations)" via the same advNote builder that
  // handles the spell pillar.
  // ============================================================

  function detectInvocationAdvancement(className, classId, level) {
    const spec = getInvocationAdvancementSpec(className);
    if (!spec || !Array.isArray(spec.advancingLevels)) return null;
    const passed = spec.advancingLevels.filter(lv => lv <= level);
    if (!passed.length) return null;
    return {
      levels: passed.length,
      advancingLevels: passed.slice(),
    };
  }

  function pickInvocationAdvanceTarget(advancerEntry) {
    for (const e of classPool()) {   // union — both sides
      if (e === advancerEntry) continue;
      if (INVOCATION_USING_CLASSES.has(e.className)) return e.className;
    }
    return null;
  }

  // Spellcasting-advancement types that stack for an invocation user under
  // the general rule below. 'any' is the generic "+1 level of existing
  // SPELLCASTING class" (Loremaster, Arcane Trickster, …); 'arcane' is the
  // explicit arcane form. Divine and psionic advancement do NOT stack —
  // the rule names arcane and generic only.
  const INVOCATION_STACKING_SPELL_TYPES = new Set(['arcane', 'any']);

  // Effective level of an invocation-using class, for EVERY table-1-1 lookup
  // the panel makes: invocations known, highest grade, caster level, and the
  // eldritch blast damage row.
  //
  // Two sources stack into it:
  //
  //  1. PrCs that explicitly advance the invocation pillar (Eldritch Theurge,
  //     Eldritch Disciple, Demonbinder — "+1 level of existing invocation-
  //     using class").
  //
  //  2. CArc p.18, "Warlocks and Prestige Classes": a PrC granting "+1 level
  //     of existing arcane spellcasting class" — or the generic "+1 level of
  //     existing spellcasting class" — gives a warlock NONE of its casting,
  //     but its levels "effectively stack with the warlock's level to
  //     determine his eldritch blast damage (treat his combined caster level
  //     as his warlock class level when looking at Table 1-1)", his invocation
  //     caster level, and his invocations known ("as though he had gained a
  //     level in the warlock class"). Dragon Magic states the identical rule
  //     for the Dragonfire Adept, so it's applied to both invocation classes.
  //     This is why a Warlock 10 / Loremaster 10 blasts as a Warlock 20 even
  //     though Loremaster advances no casting he has.
  //
  // A PrC is counted ONCE. Eldritch Theurge advances arcane spellcasting AND
  // invocations on the same levels — they're one set of levels, not two, and
  // double-counting would have made ET 5 worth +10.
  function effectiveInvocationLevel(target) {
    let bonus = 0;
    for (const e of classPool()) {   // union — both sides
      if (e === target) continue;
      const tgt = e.invocationAdvancesTarget;
      if (e.invocationAdvancesLevels && tgt &&
          tgt.toLowerCase() === target.className.toLowerCase()) {
        bonus += e.invocationAdvancesLevels;
        continue;   // counted — don't also count its spell advancement
      }
      if (!e.advancesLevels) continue;
      // A one-of advancer carries 'any' as its track token, but the types it
      // really names are in advancesOneOf — "divine or manifesting" must not
      // read as the generic "existing spellcasting class" and stack here.
      const types = e.advancesOneOf || e.advancesTypes || [];
      const stacking = types.filter(
        t => INVOCATION_STACKING_SPELL_TYPES.has(String(t).toLowerCase()));
      // Its levels on a stacking track only: a Mind Mage's psionic-only levels
      // are not "levels of existing arcane spellcasting class". Still counted
      // once (the max over its stacking tracks, which is advancesLevels on
      // every advancer without a per-track schedule).
      if (stacking.length) {
        bonus += Math.max(...stacking.map(t => advanceLevelsFor(e, t)));
      }
    }
    return Math.min(20, target.level + bonus);
  }

  function refreshInvocationAdvanceTarget(entry) {
    if (!entry.invocationAdvancesLevels) return;
    // A dormant target still exists: the choice is kept for when it wakes (refreshAdvanceTargets).
    const stillExists = (name) =>
      classPool().concat(dormantHeld()).some(e => e.className.toLowerCase() === name.toLowerCase());
    if (entry.invocationAdvancesTarget &&
        stillExists(entry.invocationAdvancesTarget)) return;
    const tgt = pickInvocationAdvanceTarget(entry);
    entry.invocationAdvancesTarget = tgt || null;
  }

  // ============================================================
  // Mystery-advancement pillar (Tome of Magic shadowcaster pillar)
  //
  // Parallel to the spell + maneuver + invocation pillars. Tracks
  // the mystery-pillar progression of a base mystery-using class
  // (Shadowcaster today). Two PrCs use this pillar:
  //
  //   * Master of Shadow (ToM) — advances mysteries L2-L10
  //   * Noctumancer      (ToM) — DUAL-pillar PrC. Advances mystery
  //                              AND arcane casting every level. Has
  //                              BOTH `entry.advancesLevels` (arcane
  //                              spell side) AND `entry.mystery-
  //                              AdvancesLevels` populated.
  // ============================================================

  function detectMysteryAdvancement(className, classId, level) {
    const spec = getMysteryAdvancementSpec(className);
    if (!spec || !Array.isArray(spec.advancingLevels)) return null;
    const passed = spec.advancingLevels.filter(lv => lv <= level);
    if (!passed.length) return null;
    return {
      levels: passed.length,
      advancingLevels: passed.slice(),
    };
  }

  function pickMysteryAdvanceTarget(advancerEntry) {
    for (const e of classPool()) {   // union — both sides
      if (e === advancerEntry) continue;
      if (MYSTERY_USING_CLASSES.has(e.className)) return e.className;
    }
    return null;
  }

  function effectiveMysteryLevel(target) {
    let bonus = 0;
    for (const e of classPool()) {   // union — both sides
      if (e === target) continue;
      if (!e.mysteryAdvancesLevels) continue;
      const tgt = e.mysteryAdvancesTarget;
      if (!tgt) continue;
      if (tgt.toLowerCase() === target.className.toLowerCase()) {
        bonus += e.mysteryAdvancesLevels;
      }
    }
    return Math.min(20, target.level + bonus);
  }

  function refreshMysteryAdvanceTarget(entry) {
    if (!entry.mysteryAdvancesLevels) return;
    // A dormant target still exists: the choice is kept for when it wakes (refreshAdvanceTargets).
    const stillExists = (name) =>
      classPool().concat(dormantHeld()).some(e => e.className.toLowerCase() === name.toLowerCase());
    if (entry.mysteryAdvancesTarget &&
        stillExists(entry.mysteryAdvancesTarget)) return;
    const tgt = pickMysteryAdvanceTarget(entry);
    entry.mysteryAdvancesTarget = tgt || null;
  }

  // ============================================================
  // Meldshaping pillar (Magic of Incarnum, 2026-12-08)
  //
  // Parallel to the mystery / invocation pillars. A full advancer (DB
  // `meldshaping_advancement`: Ironsoul Forgemaster, Sapphire Hierarch,
  // Soulcaster, Totem Rager, Witchborn Binder, Soul Manifester) adds each passed
  // advancing level to a base meldshaper "as if you had gained a level in the
  // meldshaping class": its meldshaper level AND its soulmelds, chakra binds and
  // essentia (e.g. magic_of_incarnum_oef.txt L16422-16433, Totem Rager).
  // Necrocarnate (DB `meldshaper_level_rule`) adds to meldshaper LEVEL only
  // (magic_of_incarnum_oef.txt L14045-14051), so it is read by meldshaperLevelOf
  // and never by the counts.
  //
  // ONE TARGET, auto-picked: the first base meldshaper in the pool, kept on
  // re-apply. The book lets a character with two meldshaping classes "decide to
  // which class to add each level" (magic_of_incarnum_oef.txt L13425-13429);
  // that per-level split is NOT modelled, as it is not for the mystery and
  // invocation pillars. (The soulmeld counters are one set of fields anyway.)
  // ============================================================

  function detectMeldshapingAdvancement(className, classId, level) {
    const spec = getMeldshapingAdvancementSpec(className);
    if (!spec || !Array.isArray(spec.advancingLevels)) return null;
    const passed = spec.advancingLevels.filter(lv => lv <= level);
    if (!passed.length) return null;
    return {
      levels: passed.length,
      advancingLevels: passed.slice(),
    };
  }

  function pickMeldshapingAdvanceTarget(advancerEntry) {
    for (const e of classPool()) {   // union — both sides
      if (e === advancerEntry) continue;
      if (INCARNUM_CLASSES.has(e.className)) return e.className;
    }
    return null;
  }

  // Levels an entry adds to meldshaper LEVEL alone, under its DB rule. The one
  // rule that exists is full_of_base / class_levels ("Each time you gain a level
  // of necrocarnate"), so every class level counts. Any other mode is left out
  // rather than guessed at.
  function meldshaperLevelOnlyLevels(entry) {
    const rule = getMeldshaperLevelRule(entry.className);
    if (!rule || rule.mode !== 'full_of_base' || rule.counts !== 'class_levels') return 0;
    return Number(entry.level) || 0;
  }

  // The class level a base meldshaper counts as for its soulmelds, essentia and
  // chakra binds: its own levels plus the passed levels of the full advancers
  // that target it. The caller caps it at the table's 20: an epic meldshaper
  // "does not gain any additional soulmelds, essentia, or chakra binds after
  // 20th level" (magic_of_incarnum_oef.txt L22869-22905).
  function effectiveMeldshapingClassLevel(target) {
    let bonus = 0;
    for (const e of classPool()) {   // union — both sides
      if (e === target) continue;
      bonus += meldshapingFullLevelsTo(e, target);
    }
    return (Number(target.level) || 0) + bonus;
  }

  // The full-advance levels advancer `e` gives base meldshaper `target` (lead 6,
  // Ryan 2026-12-08: A2). Per-level slots when it has them: with two or more base
  // meldshapers "you must decide to which class to add each level for the purpose of
  // determining your essentia pool, meldshaper level, and the number of soulmelds and
  // chakra binds available" (magic_of_incarnum_oef.txt L13425-13429). Otherwise every
  // level goes to its one target.
  function meldshapingFullLevelsTo(e, target) {
    if (!e || !e.meldshapingAdvancesLevels) return 0;
    const name = String(target.className || '').toLowerCase();
    if (Array.isArray(e.meldshapingSlots) && e.meldshapingSlots.length) {
      const lvl = Number(e.level) || 0;
      return e.meldshapingSlots.filter(s => s && s.prcLevel <= lvl
        && (s.targets || []).some(t => String(t).toLowerCase() === name)).length;
    }
    const tgt = e.meldshapingAdvancesTarget;
    return tgt && tgt.toLowerCase() === name ? e.meldshapingAdvancesLevels : 0;
  }

  // Seed / refresh `entry.meldshapingSlots`, the spell pillar's advancementSlots
  // SHAPE ({prcLevel, kind: 'choice', targets: [name]}) under its own key: a
  // Soulcaster or Sapphire Hierarch can hold spell slots AND meld slots. Only with two
  // or more base meldshapers; one meldshaper keeps the whole-PrC target. A pick that
  // still names a base meldshaper in the pool survives; the default is the whole-PrC
  // target. Necrocarnate (level-only, no multi-class clause) never gets slots.
  function seedMeldshapingSlots(entry) {
    const levels = entry.meldshapingAdvancingLevels || [];
    const bases = classPool().filter(e => e !== entry && e.classId
      && INCARNUM_CLASSES.has(e.className)).map(e => e.className);
    if (!entry.meldshapingAdvancesLevels || !levels.length || bases.length < 2) {
      delete entry.meldshapingSlots;
      return;
    }
    const def = bases.includes(entry.meldshapingAdvancesTarget)
      ? entry.meldshapingAdvancesTarget : bases[0];
    const prev = new Map((entry.meldshapingSlots || []).map(s => [s.prcLevel, s]));
    entry.meldshapingSlots = levels.map((lvl) => {
      const p = prev.get(lvl);
      const t = p && (p.targets || [])[0];
      return { prcLevel: lvl, kind: 'choice', targets: [bases.includes(t) ? t : def] };
    });
  }

  // A base meldshaper's meldshaper level, with the parts it came from. Its own
  // levels, plus every advance targeting it (full and level-only); a soulborn's is
  // one-half (magic_of_incarnum_oef.txt L2518-2519, L5116-5117), rounded down
  // (players_handbook_premium_edition.txt L44490-44491). NOT capped at 20: "His
  // meldshaper level continues to increase" (magic_of_incarnum_oef.txt
  // L22869-22905). Distinct per class, "in much the same way as a cleric/wizard has
  // discrete spellcasting levels" (magic_of_incarnum_oef.txt L5118-5122).
  function meldshaperLevelOf(target) {
    let levels = Number(target.level) || 0;
    const parts = [`${target.className} ${levels}`];
    for (const e of classPool()) {   // union — both sides
      if (e === target) continue;
      const tgt = e.meldshapingAdvancesTarget;
      const whole = !!tgt && tgt.toLowerCase() === target.className.toLowerCase();
      const add = meldshapingFullLevelsTo(e, target) + (whole ? meldshaperLevelOnlyLevels(e) : 0);
      if (!add) continue;
      levels += add;
      parts.push(`${e.className} +${add}`);
    }
    const half = target.className === 'Soulborn';
    return { className: target.className, levels, half, parts,
             level: half ? Math.floor(levels / 2) : levels };
  }

  // Necrocarnate's OWN soulmeld and chakra-bind increments (Ryan, 2026-12-08:
  // "we'll want to make sure we have handling for the extra soulmelds and binds it
  // *does* give"). Its table prints them in the Special column, "Extra soulmeld" at
  // 4th / 7th / 10th / 13th and "Extra chakra bind" at 4th / 8th / 12th
  // (magic_of_incarnum_oef.txt L14057-14083; the features at L14109-14114). They are
  // read from there, the way eldritch blast reads its dice, so a re-walk is picked
  // up with no code change. "extra" is REQUIRED: rows 3 / 8 / 11 / 13 also print
  // "Chakra bind(s) (...)", which opens a chakra TIER and adds no bind. Each phrase
  // counts once per row. test_db.TestMeldshapingAdvancement guards the same cells
  // from the DB side, and fails on any other class whose table prints either phrase.
  const EXTRA_SOULMELD_RE = /\bextra soulmelds?\b/i;
  const EXTRA_CHAKRA_BIND_RE = /\bextra chakra binds?\b/i;
  function meldshapingIncrementsOf(entry) {
    const out = { soulmelds: 0, chakra_binds: 0 };
    if (!entry || !entry.classId) return out;
    for (const r of levelsUpTo(entry.classId, entry.level)) {
      const sp = String(r.special || '');
      if (EXTRA_SOULMELD_RE.test(sp)) out.soulmelds++;
      if (EXTRA_CHAKRA_BIND_RE.test(sp)) out.chakra_binds++;
    }
    return out;
  }

  function refreshMeldshapingAdvanceTarget(entry) {
    refreshMeldshapingWholeTarget(entry);
    seedMeldshapingSlots(entry);
  }

  function refreshMeldshapingWholeTarget(entry) {
    // An entry needs a target for ANY of the three things it can give a base
    // meldshaper: full advances, level-only levels, or its own printed increments.
    // The increments are checked on their own so they never hinge on the rule.
    const inc = (entry.meldshapingAdvancesLevels || meldshaperLevelOnlyLevels(entry))
      ? null : meldshapingIncrementsOf(entry);
    if (inc && !inc.soulmelds && !inc.chakra_binds) return;
    // A dormant target still exists: the choice is kept for when it wakes (refreshAdvanceTargets).
    const stillExists = (name) =>
      classPool().concat(dormantHeld()).some(e => e.className.toLowerCase() === name.toLowerCase());
    if (entry.meldshapingAdvancesTarget &&
        stillExists(entry.meldshapingAdvancesTarget)) return;
    const tgt = pickMeldshapingAdvanceTarget(entry);
    entry.meldshapingAdvancesTarget = tgt || null;
  }

  function refreshAllManeuverTabs() {
    for (const target of classPool()) {   // union — martial adepts on both sides
      if (!MARTIAL_ADEPT_CLASSES.has(target.className)) continue;
      const panel = findExistingCasterPanel('maneuvers', target.className);
      if (!panel) continue;
      // A race-owned racial-initiation panel (Valkyrie's swordsage track) is
      // IL-managed by the racial pass below — skip it in the per-class loop so
      // the two don't fight over the same .tom-init-level.
      if (panel.dataset.fromRace) continue;
      const il = effectiveInitiatorLevel(target);
      const ilField = panel.querySelector('.tom-init-level');
      if (!ilField) continue;
      // Only push the picker's computed IL when the field was
      // auto-filled (data-from-class === target.className). User-typed
      // values clear the marker, so we leave them alone.
      const fromCls = ilField.dataset.fromClass;
      if (fromCls && fromCls === target.className) {
        ilField.value = String(il);
        ilField.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (!ilField.value.trim()) {
        // Field is blank — fill and tag so subsequent refreshes can
        // update it (and so removeClass strips it via the standard
        // data-from-class sweep).
        ilField.value = String(il);
        ilField.dataset.fromClass = target.className;
        if (!ilField.dataset.fromClassWired) {
          ilField.dataset.fromClassWired = '1';
          ilField.addEventListener('input', (ev) => {
            if (ev.isTrusted) delete ilField.dataset.fromClass;
          });
        }
        ilField.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    // Racial initiation pass — a race's racial_casting maneuvers track
    // (Valkyrie's swordsage initiation, base IL 10) STACKS with class levels:
    // IL = racial base + levels in the stacks_with class, or + all martial-
    // adept levels for a category ("martial adept"). Runs regardless of applied
    // classes, so removing the class reverts the panel to the racial base.
    document.querySelectorAll(
      '#spells-content [data-caster-type="maneuvers"][data-from-race]'
    ).forEach((panel) => {
      const base = parseInt(panel.dataset.racialBase || '0', 10);
      if (!base) return;
      const asClass = (panel.dataset.racialAsClass || '').toLowerCase();
      const stacksWith = (panel.dataset.racialStacksWith || '').toLowerCase();
      let add = 0;
      if (asClass) {
        const e = classPool().find(c => c.className.toLowerCase() === asClass);
        if (e) add = e.level || 0;
      } else if (stacksWith.includes('martial adept')) {
        add = classPool()
          .filter(c => !c.custom && (MARTIAL_ADEPT_CLASSES.has(c.className)
            || getManeuverAdvancementSpec(c.className)))
          .reduce((s, c) => s + (c.level || 0), 0);
      }
      const ilField = panel.querySelector('.tom-init-level');
      if (ilField) {
        ilField.value = String(Math.min(20, base + add));
        ilField.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  }

  // Push the EFFECTIVE invocation level (base class level + every
  // invocation-advancing PrC level targeting it) into each invocation
  // panel, then re-derive that panel's per-level counts at the effective
  // level. Mirrors refreshAllManeuverTabs for the invocation pillar.
  //
  // Until 2026-07-31 effectiveInvocationLevel was computed and thrown
  // away — nothing called it — so Eldritch Theurge / Eldritch Disciple /
  // Demonbinder advanced nothing the player could see: a Warlock 5 /
  // Eldritch Theurge 5 still showed caster level 5 and 3 invocations
  // known instead of 10 / 6.
  function refreshAllInvocationTabs() {
    for (const target of classPool()) {   // union — both gestalt sides
      if (!INVOCATION_USING_CLASSES.has(target.className)) continue;
      const panel = findExistingCasterPanel('invocations', target.className);
      if (!panel) continue;
      const lvl = effectiveInvocationLevel(target);
      makeClassFieldSetter(panel, target.className)(
        '.invo-caster-level', String(lvl));
      populateInvocationPanelCounts(
        panel, target.className, lvl, target.classId);
    }
  }

  // Psionic pillar. Reported for Anarchic Initiate (rmsctcbfu-hzqj); the
  // fault was not that PrC — it was that this pillar did not exist, so ALL
  // 15 psionic-advancing PrCs silently advanced nothing. Psion 10 / Anarchic
  // Initiate 5 showed manifester level 10, PP 88, powers known 21: identical
  // to Psion 10 alone.
  //
  // No parallel summation is needed. Psionic PrCs already flow through
  // detectSpellAdvancement -> refreshAdvanceTargets (their DB `advancement`
  // is `{types: ["psionic"], ...}`), so their resolved targets and level
  // counts already live in the SAME advancesTargets machinery the spell
  // pillar reads — effectiveSpellLevel is therefore already correct for a
  // manifester, including per-level-choice PrCs and dual advancers like
  // Cerebremancer. Only the WRITE side was missing: nothing ever pushed the
  // effective level into the psionics panel.
  //
  // populatePsionicPanelCounts then re-derives PP/day, powers known and max
  // power level from the BASE class's own class_table at the effective
  // level, which is exactly the 3.5 rule for "+1 level of existing
  // manifesting class".
  function refreshAllPsionicTabs() {
    for (const target of classPool()) {   // union — both gestalt sides
      if (!PSIONIC_CLASSES.has(target.className)) continue;
      const panel = findExistingCasterPanel('psionics', target.className);
      if (!panel) continue;
      const lvl = effectiveSpellLevel(target);
      makeClassFieldSetter(panel, target.className)(
        '.psi-manifester-level', String(lvl));
      populatePsionicPanelCounts(panel, target.className, lvl, target.classId);
    }
  }

  // Mystery pillar (Shadowcaster). Same dead-code fix as above: Master of
  // Shadow / Noctumancer levels never reached the panel's Caster Level.
  // Mysteries-known isn't a class_table column (it's a per-level rule in
  // the class text), so the level is all we can push.
  function refreshAllMysteryTabs() {
    for (const target of classPool()) {   // union — both gestalt sides
      if (!MYSTERY_USING_CLASSES.has(target.className)) continue;
      const panel = findExistingCasterPanel('shadowcaster', target.className);
      if (!panel) continue;
      makeClassFieldSetter(panel, target.className)(
        '.sh-caster-level', String(effectiveMysteryLevel(target)));
    }
  }

  // Meldshaping pillar. Each base meldshaper's soulmeld / essentia / chakra-bind
  // counts come from its class-table row at its EFFECTIVE class level (capped at
  // 20), and the Equipment tab's read-only Meldshaper Level shows each one's
  // meldshaper level. populateIncarnumCounts keeps its rule: it fills a counter
  // only while it is empty, "0", or still auto-filled, so a typed value stands.
  // ---- The soulmeld counters as TOTALS (2026-12-08, Ryan approved C1) ----------
  // Magic of Incarnum combines counts across classes (magic_of_incarnum_oef.txt
  // L1824-1846): "a single essentia pool consisting of all the essentia you have
  // acquired from your class levels and other sources" (L1824-1826), soulmelds and
  // binds per class ("four incarnate soulmelds and four totemist soulmelds",
  // L1839-1840). The sheet has ONE counter set and soulmeld slots carry no class,
  // so it shows the SUM; which list / chakra each class's melds use is not modelled.
  // The Constitution cap on the soulmeld total is equipment.js recalcSoulmelds'.
  //
  // A COUNT SOURCE is any class whose table row carries a count column, found from
  // the data: the three base meldshapers at their effective level, and Spinemeld
  // Warrior / Umbral Disciple / Incandescent Champion at their own.

  // "You gain 1 point of essentia." ends 28 Magic of Incarnum feat benefits (e.g.
  // Azure Enmity, magic_of_incarnum_oef.txt L3370), each +1 per copy taken. Read
  // from the DB so a re-walk is picked up; test_db.TestIncarnumCountFeats pins the
  // 28 and the sentence. Bonus Essentia's own benefit starts with the same words.
  const ESSENTIA_FEAT_SENTENCE = 'You gain 1 point of essentia.';
  // Races: "Essentia Pool: An azurin's essentia pool is permanently increased by 1"
  // (L690-692), the duskling's the same (L915-917). Matched on the printed trait
  // NAME: the DB's two trait descriptions are paraphrases ("Permanent +1
  // essentia...", a TODO lead), so the printed sentence is not there to match.
  const ESSENTIA_RACE_PHRASE = '"name": "Essentia Pool"';
  // The feats whose counts are not that sentence (magic_of_incarnum_oef.txt):
  //   Bonus Essentia (L3506-3511): "You gain 1 point of essentia. If you are capable
  //     of shaping soulmelds, you instead gain 2 points of essentia." Not repeatable.
  //   Bonus Soulmeld [Epic] (L22914-22923): "The number of soulmelds for that class
  //     you can have shaped at any given time increases by one." Repeatable.
  //   Epic Essentia [Epic] (L22924-22931): "You gain 3 points of essentia."
  //     Repeatable.
  //   Extra Chakra Bind [Epic] (L22932-22939): "The number of chakras to which you
  //     can bind soulmelds increases by one." Repeatable.
  const INCARNUM_COUNT_FEATS = {
    'bonus essentia':    { essentia: 1, essentiaIfShaper: 2 },
    'bonus soulmeld':    { soulmelds: 1 },
    'epic essentia':     { essentia: 3 },
    'extra chakra bind': { chakra_binds: 1 },
  };
  let _essentiaNames = null;
  function essentiaGrantNames() {
    if (_essentiaNames) return _essentiaNames;
    const out = { feats: new Set(), races: new Set() };
    try {
      for (const r of DB.query("SELECT name FROM entry WHERE type = 'feat' AND " +
          "json_extract(data, '$.benefit') LIKE ?", ['%' + ESSENTIA_FEAT_SENTENCE + '%'])) {
        out.feats.add(String(r.name).toLowerCase());
      }
      for (const r of DB.query("SELECT name FROM entry WHERE type = 'race' AND data LIKE ?",
          ['%' + ESSENTIA_RACE_PHRASE + '%'])) {
        out.races.add(String(r.name).toLowerCase());
      }
    } catch (e) { return out; }   // no DB yet: count nothing, cache nothing
    _essentiaNames = out;
    return out;
  }
  // Each taken feat's name (line one, a trailing "(choice)" dropped, lower-cased),
  // with its copy count: the Feats tab's own reading (feats.js hasFeat).
  function takenFeatCounts() {
    const counts = new Map();
    if (typeof document === 'undefined') return counts;
    document.querySelectorAll('#feats-container .feat-entry').forEach((ta) => {
      const n = String(ta.value || '').trim().split(/\r?\n/)[0].trim()
        .toLowerCase().replace(/\s*\([^)]*\)\s*$/, '');
      if (n) counts.set(n, (counts.get(n) || 0) + 1);
    });
    return counts;
  }
  function characterRaceName() {
    if (typeof document === 'undefined') return '';
    const el = document.querySelector('#char-race');
    return String((el && el.value) || '').trim().toLowerCase();
  }
  // What feats and the race add: { soulmelds, essentia, chakra_binds, why: [] }.
  function incarnumGrantCounts(canShape) {
    const out = { soulmelds: 0, essentia: 0, chakra_binds: 0, why: [] };
    const names = essentiaGrantNames();
    for (const [name, n] of takenFeatCounts()) {
      const special = INCARNUM_COUNT_FEATS[name];
      if (special) {
        if (special.essentia) {
          const per = (canShape && special.essentiaIfShaper) || special.essentia;
          // Bonus Essentia is not repeatable: one copy counts.
          const copies = special.essentiaIfShaper ? 1 : n;
          out.essentia += per * copies;
          out.why.push(`${name}: +${per * copies} essentia`);
        }
        if (special.soulmelds) { out.soulmelds += n; out.why.push(`${name}: +${n} soulmeld`); }
        if (special.chakra_binds) { out.chakra_binds += n; out.why.push(`${name}: +${n} bind`); }
      } else if (names.feats.has(name)) {
        out.essentia += n;
        out.why.push(`${name}: +${n} essentia`);
      }
    }
    const race = characterRaceName();
    if (race && names.races.has(race)) { out.essentia += 1; out.why.push(`${race}: +1 essentia`); }
    return out;
  }

  // The class sums: { totals, why, canShape, marker, shown }.
  function incarnumClassCounts() {
    const totals = { soulmelds: 0, essentia: 0, chakra_binds: 0 };
    const why = [];
    const shown = [];
    let canShape = false, marker = null;
    for (const e of classPool()) {   // union — both gestalt sides
      if (!e.classId || !e.className) continue;
      const isBase = INCARNUM_CLASSES.has(e.className);
      const lvl = isBase ? Math.min(20, effectiveMeldshapingClassLevel(e)) : (Number(e.level) || 0);
      if (isBase) shown.push(meldshaperLevelOf(e));
      if (lvl < 1) continue;
      const row = classTableRowAt(e.classId, lvl);
      const cols = row && row.columns;
      if (!cols || (cols.soulmelds == null && cols.essentia == null && cols.chakra_binds == null)) continue;
      marker = marker || e.className;
      // Increments a PrC grants of its own (Necrocarnate), ADDED to its target's
      // row: they raise soulmelds / binds, never the row's level and never essentia.
      const extra = { soulmelds: 0, chakra_binds: 0 };
      if (isBase) {
        for (const o of classPool()) {   // union — both sides
          if (o === e) continue;
          const tgt = o.meldshapingAdvancesTarget;
          if (!tgt || tgt.toLowerCase() !== e.className.toLowerCase()) continue;
          const inc = meldshapingIncrementsOf(o);
          extra.soulmelds += inc.soulmelds;
          extra.chakra_binds += inc.chakra_binds;
        }
      } else if (cols.soulmelds != null) {
        // A meldshaper of its own (Spinemeld Warrior): "Your meldshaper level for
        // these soulmelds equals your spinemeld warrior level" (L15798-15799).
        // Not an advancement target (Ryan, 2026-12-08).
        shown.push({ className: e.className, level: lvl, half: false,
                     parts: [`${e.className} ${lvl}`] });
      }
      const bits = [];
      for (const k of ['soulmelds', 'essentia', 'chakra_binds']) {
        if (cols[k] == null) continue;
        const n = (Number(cols[k]) || 0) + (extra[k] || 0);
        totals[k] += n;
        bits.push(`${n} ${k === 'chakra_binds' ? 'binds' : k}`);
      }
      if ((Number(cols.soulmelds) || 0) > 0) canShape = true;
      why.push(`${e.className} ${lvl}: ${bits.join(', ')}`);
    }
    return { totals, why, canShape, marker, shown };
  }

  function refreshAllMeldshaping() {
    const cls = incarnumClassCounts();
    const add = incarnumGrantCounts(cls.canShape);
    const granted = add.soulmelds || add.essentia || add.chakra_binds;
    // A character with no count-source class can still have an essentia pool from
    // feats or race ("If he doesn't have an essentia pool, this trait grants him
    // one", L690-692); its marker is then its first class.
    const own = classPool().filter(e => e.classId && e.className).map(e => e.className);
    const marker = cls.marker || (granted ? own[0] : null);
    if (marker) {
      const t = cls.totals;
      writeIncarnumTotals(marker, {
        soulmelds: t.soulmelds + add.soulmelds,
        essentia: t.essentia + add.essentia,
        chakra_binds: t.chakra_binds + add.chakra_binds,
      }, cls.why.concat(add.why), new Set(own));
    }
    renderMeldshaperLevel(cls.shown);
  }

  // The one writer of #sm-max-soulmelds / -essentia / -binds. A typed value wins:
  // a field is rewritten only while empty, "0", or still marked by one of the
  // character's classes. The marker is a CLASS name because _fromClassMarkers
  // persists only markers naming the character's own classes (collectData /
  // loadData), so an auto-filled total keeps tracking after a reload.
  function writeIncarnumTotals(marker, totals, why, ownClasses) {
    if (typeof document === 'undefined') return;
    const tip = why.join('\n');
    const set = (sel, val) => {
      const el = document.querySelector(sel);
      if (!el) return;
      const cur = (el.value || '').trim();
      const stillAuto = !!el.dataset.fromClass && ownClasses.has(el.dataset.fromClass);
      if (cur !== '' && cur !== '0' && !stillAuto) return;
      el.dataset.fromClass = marker;
      el.title = tip;
      if (!el.dataset.fromClassWired) {
        el.dataset.fromClassWired = '1';
        el.addEventListener('input', (ev) => {
          if (ev.isTrusted) delete el.dataset.fromClass;
        });
      }
      if (cur === String(val)) return;
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('#sm-max-soulmelds', totals.soulmelds);
    set('#sm-max-essentia', totals.essentia);
    set('#sm-max-binds', totals.chakra_binds);
  }

  // ---- Chakra access (lead 5, 2026-12-08: WARN, never gate; Ryan approved T1) ----
  // Each class prints the chakras it opens in its Special column: "Chakra binds
  // (crown, feet, hands)", "Chakra bind (heart)", "Totem chakra bind (+1 capacity)".
  // The full advancers print their own ("You do not, however, gain any other
  // abilities of that class, such as new tiers of chakra binds", so the BASE class
  // opens tiers by its own level, not its effective one). A parenthetical that names
  // no chakra ("+1 capacity", "double bind", "+1 meldshaper level") is an upgrade.
  // Feats: Open Least / Lesser / Greater Chakra (X) (magic_of_incarnum_oef.txt
  // headers L3952 / L3978 / L3938: "choose one of the following chakras"), Open
  // Heart / Soul Chakra [Epic] (headers L22940 / L22953). Multiclass access is by
  // class (L1831-1836); the sheet's slots carry no class, so this is the UNION.
  const CHAKRA_NAMES = new Set(['crown', 'feet', 'hands', 'arms', 'brow', 'shoulders',
    'throat', 'waist', 'heart', 'soul', 'totem']);
  const CHAKRA_CELL_RE = /(totem\s+)?chakra\s+binds?\s*\(([^)]*)\)/gi;
  // null when nothing in the build opens a chakra (no warnings then); else a Set of
  // lower-cased chakra names.
  function openChakras() {
    const open = new Set();
    let any = false;
    for (const e of classPool()) {   // union — both gestalt sides
      if (!e.classId) continue;
      for (const r of levelsUpTo(e.classId, Number(e.level) || 0)) {
        const sp = String(r.special || '');
        for (const m of sp.matchAll(CHAKRA_CELL_RE)) {
          any = true;
          if (m[1]) { open.add('totem'); continue; }
          for (const part of m[2].split(/,|\band\b/)) {
            const c = part.trim().toLowerCase();
            if (CHAKRA_NAMES.has(c)) open.add(c);
          }
        }
      }
    }
    if (typeof document !== 'undefined') {
      document.querySelectorAll('#feats-container .feat-entry').forEach((ta) => {
        const line = String(ta.value || '').trim().split(/\r?\n/)[0].trim().toLowerCase();
        let m = line.match(/^open (?:least|lesser|greater) chakra\s*\(([^)]+)\)/);
        if (m && CHAKRA_NAMES.has(m[1].trim())) { open.add(m[1].trim()); any = true; return; }
        m = line.match(/^open (heart|soul) chakra\b/);
        if (m) { open.add(m[1]); any = true; }
      });
    }
    return any ? open : null;
  }

  function renderMeldshaperLevel(list) {
    if (typeof document === 'undefined') return;
    const el = document.querySelector('#sm-meldshaper-level');
    if (!el) return;
    if (!list.length) {
      el.textContent = '—';
      el.title = 'No meldshaping class (incarnate, soulborn or totemist).';
      return;
    }
    el.textContent = list.length === 1
      ? String(list[0].level)
      : list.map(m => `${m.className} ${m.level}`).join(' / ');
    el.title = list.map(m => m.half
      ? `${m.className}: (${m.parts.join(' ')}) / 2 = ${m.level}`
      : `${m.className}: ${m.parts.join(' ')} = ${m.level}`).join('\n');
  }

  // Post-load reconcile for the class-derived COUNT panels (invocations,
  // maneuvers, mysteries, psionics). On load the class hook re-applies classes
  // BEFORE Spells.loadData creates their panels, so the per-level counts were
  // never (re)stamped against the now-existing panels — leaving them without
  // the data-from-class marker (which isn't persisted for these no-id fields),
  // so they froze on the next level-up. Re-running the pillar refreshes here,
  // after the panels exist, lets makeClassFieldSetter's self-heal re-stamp the
  // markers where the loaded value already matches the derived value. It
  // deliberately does NOT touch the spellcasting slot panels — those hold
  // user-editable per-day counts that a full refresh would clobber.
  function reconcileClassPillars() {
    refreshAllManeuverTabs();
    refreshAllInvocationTabs();
    refreshAllMysteryTabs();
    refreshAllPsionicTabs();
    // The meldshaper level is a derived display (not saved), so a load has to
    // compute it; the counts keep populateIncarnumCounts' typed-value rule.
    for (const e of classPool()) refreshMeldshapingAdvanceTarget(e);
    refreshAllMeldshaping();
    // The cross-class caster levels have the same never-ran-on-load bug this
    // function exists to fix (verified 2026-09-01: poison all three of Uta's
    // CL inputs to 1, run a full recalc, they stay at 1 — because the only
    // caller, refreshAllSpellTabs, fires on class apply/remove).
    //
    // Safe to run here, and the reason is worth stating because the first
    // attempt at this was NOT safe: it needs each advancer PrC to be
    // recognisable as an advancer, and on load `hydrateStub` restores
    // `advancesTargets` / `advancementSlots` straight from the save — so
    // effectiveSpellLevel already resolves correctly without a target refresh.
    // Confirmed against Uta: her Mystic Theurge's 4/4 Bard/Sublime-Chord split
    // is intact after this runs, and the panels derive 13 / 23 / 13, matching
    // the values she had carried by hand.
    //
    // It writes `.sc-caster-level` ONLY — never the per-day slot counts the
    // "does NOT touch the spellcasting slot panels" rule above is protecting.
    applyCrossClassCasterLevels();
    // Hand-added panels exist only now: their advancer bonus and Casting Type
    // select (syncHandAddedPanels writes data-adv-bonus and the note, nothing
    // the player owns), and the class list, whose per-level chooser was drawn
    // before the panels existed and so could not show them as targets.
    syncHandAddedPanels(virtualCasters());
    renderClassList();
    // A save can already hold a class panel with no spells at the class's
    // effective level (Quall's Spellthief at CL 4, report rmwtq20h6-3t11).
    // Retire it here too, or it stays until the next class change. Removes
    // only a panel holding nothing the player made; writes no counts.
    for (const target of classPool()) {
      if (!target.classId) continue;
      const effLvl = effectiveSpellLevel(target);
      if (!getSpellcastingDataAtLevel(target.classId, effLvl)) {
        retireClassPanelWithoutSpells(target, effLvl);
      }
    }
  }

  // Strip parser-leaked sample character names (e.g. "Krusk", "Alhandra")
  // that bleed in at the end of the L20 row. Heuristic: a single trailing
  // Capitalized-Word that follows a complete scaling notation.
  function cleanDisplay(text) {
    let s = String(text || '').trim();
    s = s.replace(/(\d+\s*\/\s*(?:day|week|round|encounter|hour|hr|minute|min))\s+[A-Z][a-z]+\s*$/i, '$1');
    s = s.replace(/([+\-]?\s*\d+d\d+)\s+[A-Z][a-z]+\s*$/i, '$1');
    return s.trim();
  }

  // Strip scaling tails (counts, dice, distances, ranks) so two entries
  // for the same feature at different levels collapse onto the same key.
  function stemOf(text) {
    let s = cleanDisplay(text).toLowerCase();
    if (!s) return '';
    // Strip a trailing parenthetical that contains a DIE expression
    // ("(+1d6, +1 AC)", "(2d6; 15-ft. cone)") so dice-scaling tiers of the
    // same feature (Skirmish, Breath weapon) collapse onto one stem and
    // dedupSpecials keeps only the latest tier. Ordinal / instance parens with
    // no dice ("(1st)", "(2nd)", "(1 plane)") carry identity, so they're kept.
    s = s.replace(/\s*\([^)]*\d+\s*d\s*\d+[^)]*\)\s*$/, '');
    // Remove "+Nd6" / "Nd6"
    s = s.replace(/[+\-]?\s*\d+\s*d\s*\d+/g, '');
    // Remove "N/day", "N/week", "N/round", "N/encounter", "N/hour", "N/minute"
    s = s.replace(/\d+\s*\/\s*(?:day|week|round|encounter|hour|hr|minute|min)/gi, '');
    // Remove "N/—" or "N/-" (DR-style)
    s = s.replace(/\d+\s*\/\s*[—\-–]/g, '');
    // Remove trailing "(N)"
    s = s.replace(/\s*\(\s*\d+\s*\)\s*$/, '');
    // Remove trailing "+N ft." / "N ft."
    s = s.replace(/\s*[+\-]?\s*\d+\s*(?:ft\.?|feet)\s*$/i, '');
    // Remove trailing "+N" or "-N" or standalone "N"
    s = s.replace(/\s*[+\-]?\s*\d+\s*$/, '');
    // Collapse whitespace
    return s.replace(/\s+/g, ' ').trim();
  }

  // Skip junk entries: empty strings, em-dashes, single chars, etc.
  function isJunkEntry(text) {
    const t = String(text || '').trim();
    if (!t) return true;
    if (/^[—–\-]+$/.test(t)) return true; // pure em/en/hyphen dashes
    if (t.length < 2) return true;
    return false;
  }

  // Split a `special` column into feature entries on top-level commas AND
  // semicolons, but NEVER on separators inside parentheses. The source data
  // uses both separators ("Skirmish (+1d6), trapfinding" vs "Harvest soul
  // (1 minute); improved meldshaper level") and packs comma-lists inside
  // parens ("skirmish (+1d6, +1 AC)", "Chakra binds (arms, brow, shoulders)").
  // A naive `.split(/,/)` shattered those into fragments ("skirmish (+1d6",
  // "+1 AC)") and never split the semicolon at all — so a whole feature could
  // hide behind another (the Necrocarnate meldshaper-level bug).
  function splitSpecial(str) {
    const parts = [];
    let depth = 0, cur = '';
    for (const ch of String(str)) {
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if ((ch === ',' || ch === ';') && depth === 0) { parts.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts.filter(Boolean);
  }

  // Collapse all `special` rows from levels 1..N into a deduplicated list.
  // For each "stem group":
  //   - If all originals match (case-insensitive), it's a stacking feature
  //     (e.g. Fighter "Bonus feat" ×11). Emit once with × count.
  //   - Otherwise it's a scaling feature (e.g. "Smite evil 1/day" → "5/day").
  //     Emit only the highest-level original.
  function dedupSpecials(levelRows) {
    const groups = new Map(); // stem → [{level, original}, ...]
    for (const row of levelRows) {
      if (!row.special) continue;
      const entries = splitSpecial(row.special);
      for (const raw of entries) {
        const entry = cleanDisplay(raw);
        if (isJunkEntry(entry)) continue;
        const stem = stemOf(entry);
        if (!stem) continue;
        if (!groups.has(stem)) groups.set(stem, []);
        groups.get(stem).push({ level: row.level, original: entry });
      }
    }
    const out = [];
    for (const entries of groups.values()) {
      const originals = new Set(entries.map(e => e.original.toLowerCase()));
      // Every level the group was gained at, so a substitution level's strike can
      // tell "the one bonus feat it trades" from "all five" (replacementExtent).
      const levels = entries.map(e => Number(e.level)).sort((a, b) => a - b);
      if (originals.size === 1) {
        // Stacking — same text repeated. Use canonical-cased original.
        const e = entries[0];
        out.push({
          label: entries.length > 1
            ? `${e.original} ×${entries.length}`
            : e.original,
          firstLevel: e.level,
          levels, stacking: entries.length > 1,
        });
      } else {
        // Scaling — keep latest.
        const latest = entries.reduce((a, b) => a.level >= b.level ? a : b);
        out.push({ label: latest.original, firstLevel: latest.level,
                   levels, stacking: false });
      }
    }
    out.sort((a, b) =>
      a.firstLevel - b.firstLevel || a.label.localeCompare(b.label));
    return out;
  }

  // ---- Chip tagging helpers ------------------------------------------
  //
  // The chip list re-renders on every classes-changed event and we
  // also subscribe to class-customizations-changed (wired in init)
  // so tag badges refresh live without a page reload.

  function collectCustomizationsByClass() {
    const map = new Map();
    if (typeof ClassFeatures === 'undefined' ||
        typeof ClassFeatures.getCustomizations !== 'function') {
      return map;
    }
    const matchesCls = (typeof ClassVariants !== 'undefined' &&
                        typeof ClassVariants.matchesClass === 'function')
      ? ClassVariants.matchesClass
      : (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
    const customs = ClassFeatures.getCustomizations();
    if (!customs.length) return map;
    // Bucket each customization under every picked class it matches
    // (matchesClass handles "Sorcerer / Wizard" → both Sorcerer and
    // Wizard picked classes get the tag).
    for (const e of pickedClasses) {
      const key = e.className.toLowerCase();
      const bucket = [];
      for (const c of customs) {
        if (matchesCls(e.className, c.class)) bucket.push(c);
      }
      if (bucket.length) map.set(key, bucket);
    }
    return map;
  }

  // Compact a long sub-level name down to "<Race> Sub L<N>" — keeps
  // the chip from blowing the row width. ACF names stay verbatim
  // since they're typically short already ("Spelltouched",
  // "Ape Totem", etc.). Falls back to truncation for unusually long
  // ACF names.
  function shortenVariantName(c) {
    if (c.kind === 'Sub Level' && c.race && c.level != null) {
      return `${c.race.split(' ')[0]} Sub L${c.level}`;
    }
    if (c.name.length > 22) {
      return c.name.slice(0, 20) + '…';
    }
    return c.name;
  }

  // ---- Class customizations integration -----------------------------
  //
  // The Class Features tab hosts a structured list of selected ACFs /
  // sub levels (see class-features.js#getCustomizations). For each
  // customization whose `class` matches the typed class, we tokenize
  // its free-text `replaces` field and stick the resulting feature
  // names into a Map<feature-token-lower, {kind, name}> keyed by the
  // class-feature label we'd strike through. The info panel's
  // cumulative-features rendering then checks each feature label
  // against this map and applies the strikethrough.

  function buildReplacedMap(className) {
    if (typeof ClassFeatures === 'undefined' ||
        typeof ClassFeatures.getCustomizations !== 'function') {
      return new Map();
    }
    const customs = ClassFeatures.getCustomizations();
    if (!customs.length) return new Map();
    const matchesCls = (typeof ClassVariants !== 'undefined' &&
                        typeof ClassVariants.matchesClass === 'function')
      ? ClassVariants.matchesClass
      : (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    const map = new Map();
    for (const c of customs) {
      if (!matchesCls(className, c.class)) continue;
      // Prefer the clean, pre-extracted replaced-feature list (class-variants
      // parses it out of the entry, honoring "alters/augments — does not
      // replace"). Fall back to tokenizing the prose `replaces` for
      // hand-added rows / legacy saves that lack it.
      let tokens;
      if (c.replacesFeatures) {
        tokens = String(c.replacesFeatures).split('|').map(t => t.trim()).filter(Boolean);
      } else if (c.replaces) {
        tokens = c.replaces
          .split(/\s*(?:,|;|\band\b)\s*/i)
          .map(t => t.replace(/\([^)]*\)/g, '').trim())
          .filter(Boolean);
      } else {
        continue;
      }
      // `level` and `all` feed replacementExtent: several substitution levels can
      // trade the same feature (Planar Handbook's Fighter 4, 8 and 12 each trade
      // one bonus feat), and each trades only what its own level grants.
      const lvl = (c.level === '' || c.level == null) ? null : Number(c.level);
      const one = { kind: c.kind, name: c.name, level: Number.isFinite(lvl) ? lvl : null };
      for (const t of tokens) {
        const key = t.toLowerCase();
        if (!map.has(key)) map.set(key, { ...one, all: [one] });
        else if (!map.get(key).all.some(m => m.name === one.name)) map.get(key).all.push(one);
      }
    }
    return map;
  }

  // How much of a matched feature label a customization actually takes.
  // → null (nothing in effect at this level), { full: true }, or
  //   { full: false, replaced, of } (stacking) / { full: false } (scaling).
  //
  // A SUBSTITUTION LEVEL IS ONE LEVEL, so it can only trade what that level
  // grants. The deduped list shows a feature once, though: "Bonus feat ×5" for
  // five bonus feats, "Smite evil 3/day" for three steps of one feature. Striking
  // that whole label when Planar Handbook's Align Puissance trades the 8th-level
  // bonus feat said the fighter had lost all five. So a sub level's mark is:
  //   - stacking ("×N"): full only if every instance is traded, else "k of N";
  //   - scaling / single: full if the feature is first gained at or after the
  //     trading level (Champions of Valor's Bird of Prey, L1, takes smite evil
  //     entirely), partial if it was gained earlier (Alignment Purity, L10, takes
  //     the 3/day step; 1/day and 2/day stay; Planar Dismissal, L4, only lowers
  //     turning).
  // A sub level above `atLevel` has traded nothing yet. ACFs keep the full strike:
  // their trades span different numbers of levels and nothing in the data says
  // how many, so the level cannot bound them.
  function replacementExtent(entry, meta, atLevel) {
    if (!meta) return null;
    const all = Array.isArray(meta.all) && meta.all.length ? meta.all : [meta];
    const isSub = m => m.kind === 'Sub Level' && Number.isFinite(m.level);
    if (!all.every(isSub)) return { full: true };
    const at = Number(atLevel);
    const active = Number.isFinite(at) ? all.filter(m => m.level <= at) : all;
    if (!active.length) return null;
    const levels = entry && Array.isArray(entry.levels) ? entry.levels : null;
    if (!levels || !levels.length) return { full: true };
    const traded = new Set(active.map(m => m.level));
    if (entry.stacking) {
      const replaced = levels.filter(l => traded.has(l)).length;
      if (replaced === levels.length) return { full: true };
      if (replaced === 0) return null;     // its instance is not in this list
      return { full: false, replaced, of: levels.length };
    }
    return levels[0] >= Math.min(...traded) ? { full: true } : { full: false };
  }

  // Does `shorter` align to the START of `longer`, ending on a word
  // boundary? This is the load-bearing distinction between a scaling
  // suffix and a genuinely different feature:
  //   "fast movement"  ⊑ "fast movement +20 ft."     → same feature
  //   "bonus feat"     ⊑ "bonus feat ×2"             → same feature
  //   "uncanny dodge"  ⋢ "improved uncanny dodge"    → DIFFERENT feature
  // A plain substring test can't tell those apart, because the third
  // case is a suffix rather than a prefix. 3.5 is full of "improved X" /
  // "greater X" pairs that coexist, so suffix matching silently strikes
  // the base feature alongside the upgraded one.
  function alignsAsPrefix(longer, shorter) {
    if (!longer.startsWith(shorter)) return false;
    if (longer.length === shorter.length) return true;
    return /[^a-z0-9]/.test(longer[shorter.length]);
  }

  // A CLOSED list of words that mark a label as the same feature at a higher
  // tier, so replacing the base also replaces the upgrade: lose Rage and you
  // lose Greater/Mighty/Tireless Rage; lose Evasion and you lose Improved
  // Evasion; lose Favored Enemy and you lose the 2nd/3rd/… picks.
  // Deliberately closed rather than "any leading word", because the leading
  // word is usually what makes a feature DISTINCT — undead wild shape,
  // psionic sneak attack, teamwork trap sense, armored uncanny dodge and
  // mass suggestion all coexist with their base feature and must not be
  // struck along with it.
  const TIER_QUALIFIER =
    /^(?:greater|lesser|improved|superior|supreme|advanced|mighty|tireless|\d+(?:st|nd|rd|th))\s+/;
  function isTierUpgradeOf(label, token) {
    const m = TIER_QUALIFIER.exec(label);
    if (!m) return false;
    return alignsAsPrefix(label.slice(m[0].length), token);
  }

  // Match a class-feature label against the replaced-map's tokens. The
  // strings diverge in irritating ways — the cumulative list renders
  // "Fast movement +20 ft." / "Bonus feat ×2" while the ACF `replaces`
  // says "fast movement" / "bonus feat" — so we match a token against a
  // label in either direction, but only PREFIX-aligned (see above), and
  // we prefer the LONGEST matching token so an "improved uncanny dodge"
  // token isn't beaten to the punch by a bare "uncanny dodge" one.
  // Returns the matching customization meta or null.
  // `printedEntries` (optional): every feature entry the class's table prints,
  // lowercased, from printedFeatureSet. Without it the longer-token rule below
  // is not applied, which is the old behaviour.
  function findReplacement(featureLabel, replacedMap, printedEntries) {
    if (!replacedMap || replacedMap.size === 0) return null;
    // A leading article is part of a printed name ("A thousand faces"), but
    // class-variants' token cleaning drops it ("thousand faces"), so neither
    // side may count it.
    const bare = s => s.replace(/^(?:a|an|the)\s+/, '');
    const label = bare(String(featureLabel || '').toLowerCase().trim());
    if (!label) return null;
    // Exact match first (fastest, most accurate).
    if (replacedMap.has(label)) return replacedMap.get(label);
    // A one-word qualifier on a token ("ki strike (adamantine)") only tells
    // apart labels that carry one: the monk prints "Ki strike (magic)",
    // "(lawful)" and "(adamantine)" and holds all three. Against a label with
    // none ("1st favored enemy") it is set aside, so UA's "Favored Enemy
    // (option)" still finds the ranger's favored enemies.
    const labelQualified = /\([^()]*\)/.test(label);
    let best = null, bestLen = 0;
    for (const [rawToken, meta] of replacedMap) {
      let token = bare(rawToken);
      if (!labelQualified) token = token.replace(/\s*\([A-Za-z][A-Za-z'-]*\)\s*$/, '');
      if (token.length < 4) continue;
      if (token === label) return meta;
      // A token LONGER than the label usually carries prose ("special mount.",
      // "woodland stride at 2nd level", "track->urban tracking") and still names
      // the label's feature. But a token that is itself a feature this class
      // prints ("combat style mastery") names THAT feature, and must not also
      // strike its prefix ("Combat style": Dragon #340's Indomitable Mind did).
      const longer = alignsAsPrefix(token, label) &&
        !(printedEntries && printedEntries.has(token));
      if (!alignsAsPrefix(label, token) && !longer &&
          !isTierUpgradeOf(label, token)) continue;
      if (token.length > bestLen) { best = meta; bestLen = token.length; }
    }
    return best;
  }

  // Every feature entry a class's table prints, at any level, lowercased and
  // without a leading article: the set findReplacement checks a long token
  // against.
  function printedFeatureSet(classId) {
    const out = new Set();
    for (const row of fetchClassTable(classId)) {
      for (const piece of splitSpecial(row.special || '')) {
        const t = cleanDisplay(piece).toLowerCase().trim().replace(/^(?:a|an|the)\s+/, '');
        if (t && !isJunkEntry(t)) out.add(t);
      }
    }
    return out;
  }

  // Build label -> boost for the cumulative list of `cls` at `level`, given
  // the character's classes and feats. Returns an empty Map when no stacking
  // feat applies, which is the overwhelmingly common case.
  //
  // The substitution is deliberately per-FEATURE: only the progression the
  // feat names advances. Everything else in the list stays at the real class
  // level, because that's what the feats actually say.
  function applyLevelStacking(cls, level, cumulative) {
    const out = new Map();
    const additions = [];
    const empty = { map: out, additions };
    if (typeof ClassLevelStacking === 'undefined') return empty;
    const hasFeat = (typeof Feats !== 'undefined' && Feats.hasFeat)
      ? Feats.hasFeat : null;
    if (!hasFeat) return empty;
    // The class being previewed counts at the level being previewed, even if
    // it isn't applied yet — so the preview answers "what would I get?". It
    // replaces what the sheet holds for that class (resolve keeps the higher
    // of two rows, so leaving the old row in hid a lowered preview), and
    // `level` is already its class level (previewClassLevel). Every other
    // class counts at its class level, one row each (featureClasses).
    const previewKey = String(cls.class).toLowerCase();
    const levels = featureClasses()
      .filter(e => classKeyOf(e) !== previewKey)
      .map(e => ({ className: e.className, level: e.level }));
    levels.push({ className: cls.class, level: Number(level) || 0 });
    const grants = ClassLevelStacking.resolve(levels, hasFeat)
      .filter(g => String(g.target).toLowerCase() === String(cls.class).toLowerCase());
    if (!grants.length) return empty;

    for (const g of grants) {
      // The same class table, read at the effective level.
      const boosted = dedupSpecials(levelsUpTo(cls.class_id, g.effectiveLevel));
      // Pair base and boosted on the SAME feature stem, one stem at a time.
      // Matching against the grant's whole feature list instead cross-wires
      // multi-feature grants: Daring Outlaw boosts both grace and the dodge
      // bonus, and a list-wide lookup paired "Grace +1" with "Dodge bonus
      // +2" — the right numbers attached to the wrong feature.
      for (const stem of g.features) {
        const one = [stem];
        const base = cumulative.find(c => ClassLevelStacking.labelMatches(c.label, one));
        const hit = boosted.find(b => ClassLevelStacking.labelMatches(b.label, one));
        if (!hit) continue;
        if (!base) {
          // The effective level GRANTS a feature the real level hasn't
          // reached yet — Daring Outlaw's dodge bonus starts at swashbuckler
          // 5, so a rogue 7 / swashbuckler 4 doesn't have it in their own
          // list, but the book's own example says the feat confers it.
          additions.push({
            label: hit.label, baseLabel: null, feat: g.feat,
            target: g.target, baseLevel: g.baseLevel,
            effectiveLevel: g.effectiveLevel, from: g.from,
          });
          continue;
        }
        if (hit.label === base.label) continue;
        out.set(base.label, {
          label: hit.label, baseLabel: base.label, feat: g.feat,
          target: g.target, baseLevel: g.baseLevel,
          effectiveLevel: g.effectiveLevel, from: g.from,
        });
      }
    }
    return { map: out, additions };
  }

  // The class level an Apply would give: the levels typed, plus, on a gestalt
  // character, the class's levels on the OTHER side (Apply replaces this side's
  // entry for the class, so this side's current levels are not added). Wizard 3
  // typed for Side B beside Side A's Wizard 3 previews a 6th-level wizard.
  function previewClassLevel(className, level) {
    if (!gestalt) return level;
    const other = activeSide === 'B' ? pickedClasses : pickedClassesB;
    const k = String(className || '').toLowerCase();
    return level + other.filter(e => classKeyOf(e) === k)
      .reduce((n, e) => n + (Number(e.level) || 0), 0);
  }

  function updatePreview(panel, typedName, levelStr) {
    const cls = lookupClass(typedName);
    const typed = parseInt(levelStr, 10);
    if (!cls || !typed || typed < 1) {
      panel.style.display = 'none';
      panel.innerHTML = '';
      return;
    }
    // Everything below reads the class at its CLASS level (previewClassLevel).
    const level = previewClassLevel(cls.class, typed);
    const lvlRow = levelData(cls.class_id, level);

    // A monster class's labels say nothing about its numbers; its table does. An
    // ordinary class's labels do, apart from any cell its table prints off the formula.
    const pool = monsterPool({ classId: cls.class_id });
    const printed = pool ? pool.at(level).printed : null;
    const off = (!pool && ordinaryOffset({
      classId: cls.class_id, level,
      prog: { bab: cls.bab_progression, fort: cls.fort_progression,
              ref: cls.ref_progression, will: cls.will_progression },
    })) || { bab: 0, fort: 0, ref: 0, will: 0 };
    const bab  = printed ? printed.bab  : babAt(cls.bab_progression, level) + off.bab;
    const fort = printed ? printed.fort : saveAt(cls.fort_progression, level) + off.fort;
    const ref  = printed ? printed.ref  : saveAt(cls.ref_progression, level) + off.ref;
    const will = printed ? printed.will : saveAt(cls.will_progression, level) + off.will;

    const bits = [];
    // A gestalt class whose levels on the other side add to these says so: the
    // numbers below are the class's at that class level.
    const otherSide = activeSide === 'B' ? 'A' : 'B';
    const joined = level !== typed
      ? ` <span class="mc-preview-class-level" style="opacity:.8">→ ${escapeHtml(cls.class)} ` +
        `${level} with Side ${otherSide}'s ${level - typed}</span>`
      : '';
    bits.push(`<b>${escapeHtml(cls.class)} ${typed}</b>${joined}` +
      ` <span style="opacity:.7">(${escapeHtml(cls.version || '?')})</span>`);
    // PrC requirements — pull from the entry data and render via
    // Lookup with the Feats sub-field as clickable pills. Goes first
    // because it gates entry to the class. Parse the whole `data` blob
    // and hand it to renderEntryRequirements so every shape resolves:
    // Capitalized dict, lowercase/snake walked dict, labeled string,
    // and the `prerequisites` string fallback. (The old code
    // json_extract'd just `$.requirements` and JSON.parse'd it, which
    // THREW on string-shaped requirements — the walked-book PrCs —
    // and silently dropped them.)
    if (window.Lookup && Lookup.renderEntryRequirements) {
      const reqRow = DB.queryOne(
        "SELECT data FROM entry WHERE id = ?", [cls.class_id]
      );
      if (reqRow && reqRow.data) {
        try {
          const reqHtml = Lookup.renderEntryRequirements(
            JSON.parse(reqRow.data)
          );
          if (reqHtml) bits.push(reqHtml);
        } catch (e) { /* malformed JSON — skip */ }
      }
    }
    if (String(cls.bab_progression || '').toLowerCase() === 'epic') {
      // An epic prestige class has no progression of its own (epicSplit).
      bits.push('<b>BAB and saves:</b> the epic bonuses, by character level ' +
        '(+1 attack at each odd level past 20th, +1 saves at each even one; ELH Table 1-1)');
    } else {
      bits.push(`<b>BAB:</b> +${bab}`);
      bits.push(`<b>Saves:</b> Fort +${fort}, Ref +${ref}, Will +${will}`);
    }

    // Weapon/armor proficiencies. Fetched per-render (not in the
    // class index) to keep the index lean — same pattern as the
    // requirements pull above. Canonical DB field is the plural
    // `weapon_armor_proficiencies` (enforced by the 2026-05-26
    // field-canon sweep); fall back to legacy singular for safety.
    const profRow = DB.queryOne(
      "SELECT json_extract(data, '$.weapon_armor_proficiencies') AS plural, " +
      "       json_extract(data, '$.weapon_armor_proficiency')   AS singular " +
      "FROM entry WHERE id = ?", [cls.class_id]
    );
    const prof = profRow && (profRow.plural || profRow.singular);
    if (prof) bits.push(`<b>Proficiencies:</b> ${escapeHtml(prof)}`);

    // Cumulative class features (1..level), with stack-vs-scale dedup.
    // If the player has any ACFs / Sub Levels for this class in their
    // Class Customizations list, strike through the features each one
    // replaces (with a tooltip naming the customization). Makes the
    // mechanical effect of the customization visible at a glance.
    const cumulative = dedupSpecials(levelsUpTo(cls.class_id, level));
    const replacedMap = buildReplacedMap(cls.class);
    if (cumulative.length) {
      // Resolve replacements across the WHOLE list before truncating.
      // Scaling features dedup to their highest tier, which sorts them to
      // the end (Scout's "Fast movement +20 ft." lands at L11), so a naive
      // slice-then-check left exactly the replaced features unchecked and
      // invisible — the Dungeon Specialist report.
      // Class-level stacking feats (Swift Ambusher, Daring Outlaw, …) make
      // ONE progression advance as if the character's levels in two classes
      // were combined. Re-read this class's table at the effective level and
      // swap in just the affected feature's tier, leaving everything else at
      // the real class level.
      const stacked = applyLevelStacking(cls, level, cumulative);
      const printed = replacedMap.size ? printedFeatureSet(cls.class_id) : null;
      const marked = cumulative.map(c => {
        const meta = findReplacement(c.label, replacedMap, printed);
        const extent = replacementExtent(c, meta, level);
        return { c, replacedBy: extent ? meta : null, extent,
                 boost: stacked.map.get(c.label) || null };
      });
      // Features the effective level grants that the real level hasn't
      // reached — they belong in the list even though the class table at
      // this level never mentions them.
      for (const add of stacked.additions) {
        marked.push({ c: { label: add.label, firstLevel: add.effectiveLevel },
                      replacedBy: null, boost: add });
      }
      // Show the first 8, then pull in any replaced feature that would
      // otherwise be hidden — showing what a customization took away is the
      // entire point of the strikethrough, so it outranks the display cap.
      const shown = marked.slice(0, 8);
      const rescued = marked.slice(8).filter(m => m.replacedBy);
      const visible = shown.concat(rescued);
      const head = visible.map(({ c, replacedBy, extent, boost }) => {
        if (replacedBy && extent && !extent.full) {
          // A substitution level traded only its own level's share of this
          // feature (see replacementExtent): the feature stays, marked.
          const subs = (replacedBy.all || [replacedBy])
            .filter(m => m.level == null || m.level <= Number(level))
            .map(m => `${m.name} (level ${m.level})`).join('; ');
          const tag = extent.of
            ? `${extent.replaced} of ${extent.of} replaced` : 'partly replaced';
          return `<span class="cf-partial" title="Partly replaced by ` +
            `${escapeHtml(replacedBy.kind)}: ${escapeHtml(subs)}. A ` +
            `substitution level trades only what its own level grants; ` +
            `the rest of this feature stays.">${escapeHtml(c.label)}` +
            `<span class="cf-partial-tag">${escapeHtml(tag)}</span></span>`;
        }
        if (replacedBy) {
          return `<span class="cf-replaced" title="Replaced by ` +
            `${escapeHtml(replacedBy.kind)}: ${escapeHtml(replacedBy.name)} ` +
            `(gained at level ${c.firstLevel})">` +
            `<s>${escapeHtml(c.label)}</s></span>`;
        }
        if (boost) {
          // Show the boosted tier, and say WHY — an unexplained higher
          // number in a level-N class's feature list reads as a bug.
          return `<span class="cf-stacked" title="${escapeHtml(boost.feat)}: ` +
            `${escapeHtml(boost.from.join(' + '))} levels stack, so this ` +
            `advances as ${escapeHtml(boost.target)} ${boost.effectiveLevel} ` +
            (boost.baseLabel
              ? `(normally ${escapeHtml(boost.baseLabel)} at ${escapeHtml(boost.target)} ${boost.baseLevel})`
              : `(not yet granted at ${escapeHtml(boost.target)} ${boost.baseLevel})`) +
            `">${escapeHtml(boost.label)}` +
            `<span class="cf-stacked-tag">${escapeHtml(boost.feat)}</span></span>`;
        }
        return `<span title="Gained at level ${c.firstLevel}">` +
               escapeHtml(c.label) + '</span>';
      }).join(', ');
      const hidden = marked.length - visible.length;
      const tail = hidden > 0
        ? ` <span style="opacity:.7">+${hidden} more</span>`
        : '';
      bits.push(`<b>Class Features (cumulative):</b> ${head}${tail}`);
    }

    if (lvlRow) {
      // `spells_per_day_json` is an array for native casters but can
      // be a STRING for advancer PrCs (e.g. Durthan stores
      // "+1 level of existing spellcasting class" verbatim in the
      // spells_per_day column). Calling `.some()` on a string throws
      // and the rest of updatePreview never runs, leaving the panel
      // empty. Guard with Array.isArray before treating as a slot
      // array — and surface the advance marker as a separate bit.
      const spd = parseJsonArray(lvlRow.spells_per_day_json);
      if (Array.isArray(spd) && spd.some(x => x !== null && x !== undefined)) {
        bits.push(`<b>Spells/Day:</b> ${formatSpellArray(spd)}`);
      } else if (typeof spd === 'string' && /level of existing/i.test(spd)) {
        bits.push(`<b>Advances:</b> ${escapeHtml(spd)}`);
      }
      // Canonical home (see rowToLevelDetail). Independent of the branch
      // above: a current blob has no string in spells_per_day at all.
      if (lvlRow.advance_text && !(typeof spd === 'string')) {
        bits.push(`<b>Advances:</b> ${escapeHtml(lvlRow.advance_text)}`);
      }
      const sk = parseJsonArray(lvlRow.spells_known_json);
      if (Array.isArray(sk) && sk.some(x => x !== null && x !== undefined)) {
        bits.push(`<b>Spells Known:</b> ${formatSpellArray(sk)}`);
      }
      if (lvlRow.power_points_per_day) {
        bits.push(`<b>PP/Day:</b> ${lvlRow.power_points_per_day}`);
      }
      if (lvlRow.powers_known) {
        bits.push(`<b>Powers Known:</b> ${lvlRow.powers_known}`);
      }
      if (lvlRow.max_power_level) {
        bits.push(`<b>Max Power Lvl:</b> ${escapeHtml(lvlRow.max_power_level)}`);
      }
    } else {
      bits.push(`<i style="opacity:.7">No data for level ${level} in this table</i>`);
    }

    let html = bits.join(' &nbsp;·&nbsp; ');

    // Structured data tables (Druid's animal companions, Ranger's
    // favored enemies, Monk unarmed damage by size, DFA breath
    // effects, …). Collapsed behind a <details> line — these run to
    // 20+ rows and the preview strip is deliberately compact (the
    // 2026-06-03 "lookups eat too much real estate" pass). Fetched
    // per-render like the requirements / proficiencies pulls above.
    if (window.RichText) {
      const tRow = DB.queryOne(
        "SELECT json_extract(data, '$.tables') AS t " +
        "FROM entry WHERE id = ?", [cls.class_id]
      );
      if (tRow && tRow.t) {
        try {
          const tables = JSON.parse(tRow.t);
          const tablesHtml = RichText.renderTables(tables);
          if (tablesHtml) {
            html += `<details class="rt-tables-details">` +
              `<summary>Data tables (${tables.length})</summary>` +
              `${tablesHtml}</details>`;
          }
        } catch (e) { /* malformed tables JSON — skip */ }
      }
    }

    panel.innerHTML = html;
    // Activate see-also pill clicks (feat names inside Requirements).
    if (window.Lookup && Lookup.wireSeeAlsoPills) {
      Lookup.wireSeeAlsoPills(panel);
    }
    if (window.ErrataBadge) ErrataBadge.attach(panel, cls.class_id);
    if (window.VersionBadge) VersionBadge.attach(panel, cls.version);
    // Append the collapsible Variants section (ACFs + Sub Levels)
    // below the main summary. Skipped silently if ClassVariants
    // didn't load (e.g. script order issue) or the class has no
    // matching variants.
    if (typeof ClassVariants !== 'undefined' &&
        typeof ClassVariants.renderInto === 'function') {
      ClassVariants.renderInto(panel, cls.class);
    }
    panel.style.display = 'block';
  }

  // The advancement an entry carries — which levels of which pillar (spell / psionic,
  // invocation, mystery) it advances — computed at `level`, with the player's choices
  // carried over from `prev` (the entry it replaces, or the entry itself when it is
  // re-stamped). `level` is the CLASS level: a gestalt class on both sides advances by
  // all its levels, through the entry that speaks for it (classSpansOf). Writes onto
  // `entry`, which may be that class's view (classView); its writes land on the entry.
  const ADVANCEMENT_STAMP_KEYS = [
    'advancesTypes', 'advancesLevels', 'advancingLevels', 'advancingLevelsByType',
    'advancesOneOf', 'perLevelChoice', 'perLevelAuto', 'autoAdvanceLowerLevels', 'requiresStyles',
    'allowsMultiAdvance', 'advancementSlots', 'advancesTargets',
    'invocationAdvancesLevels', 'invocationAdvancingLevels', 'invocationAdvancesTarget',
    'mysteryAdvancesLevels', 'mysteryAdvancingLevels', 'mysteryAdvancesTarget',
    'meldshapingAdvancesLevels', 'meldshapingAdvancingLevels', 'meldshapingAdvancesTarget',
    'meldshapingSlots',
  ];
  function stampAdvancement(entry, level, prev) {
    // Read the choices first: `prev` may be `entry` itself, cleared just below.
    const kept = prev ? {
      advancesTargets: prev.advancesTargets,
      perLevelChoice: prev.perLevelChoice,
      perLevelAuto: prev.perLevelAuto,
      advancementSlots: prev.advancementSlots,
      invocationAdvancesTarget: prev.invocationAdvancesTarget,
      mysteryAdvancesTarget: prev.mysteryAdvancesTarget,
      meldshapingAdvancesTarget: prev.meldshapingAdvancesTarget,
      meldshapingSlots: prev.meldshapingSlots,
    } : null;
    for (const k of ADVANCEMENT_STAMP_KEYS) delete entry[k];
    // Detect "+1 caster level of existing X spellcasting class" PrCs.
    const adv = detectSpellAdvancement(entry.className, entry.classId, level);
    if (adv) {
      entry.advancesTypes = adv.types;
      entry.advancesLevels = adv.levels;
      // Carried for EVERY advancer, not just the pre-declared per-level ones:
      // refreshAdvanceTargets promotes a classic advancer to per-level
      // allocation once a second eligible target appears, and it cannot do
      // that without knowing which PrC levels advance.
      if (adv.advancingLevels) entry.advancingLevels = adv.advancingLevels;
      // A per-track schedule (Mind Mage): which levels advance which track.
      // Saved with the entry, because a load does not re-stamp.
      if (adv.advancingLevelsByType) entry.advancingLevelsByType = adv.advancingLevelsByType;
      // One-of advancer: advancesTypes is ['any'] and this narrows it.
      if (adv.oneOf) entry.advancesOneOf = adv.oneOf;
      if (adv.perLevelChoice) {
        // Mark the entry so the UI renders per-level pickers and
        // effectiveSpellLevel routes to advancementSlots.
        entry.perLevelChoice = true;
        entry.autoAdvanceLowerLevels = adv.autoAdvanceLowerLevels || [];
        entry.requiresStyles = adv.requiresStyles;
        entry.allowsMultiAdvance = adv.allowsMultiAdvance;
      }
    }
    // ToB maneuver-advancement (RKV / JPM / MoN) needs no per-entry
    // stamping — effectiveInitiatorLevel reads the registry
    // (getManeuverAdvancementSpec) directly when computing each panel's IL.
    // Detect invocation-advancement (parallel pillar — Eldritch
    // Disciple, Eldritch Theurge, Demonbinder). Independent of the
    // other pillars; ET populates BOTH spell and invocation.
    const iadv = detectInvocationAdvancement(entry.className, entry.classId, level);
    if (iadv) {
      entry.invocationAdvancesLevels = iadv.levels;
      entry.invocationAdvancingLevels = iadv.advancingLevels;
    }
    // Detect mystery-advancement (parallel pillar — Master of Shadow,
    // Noctumancer). Independent of the other pillars; Noctumancer
    // populates BOTH spell (arcane) and mystery pillars on the same
    // schedule.
    const mystadv = detectMysteryAdvancement(entry.className, entry.classId, level);
    if (mystadv) {
      entry.mysteryAdvancesLevels = mystadv.levels;
      entry.mysteryAdvancingLevels = mystadv.advancingLevels;
    }
    // Detect meldshaping-advancement (parallel pillar — the Magic of Incarnum
    // PrCs and Soul Manifester). Soulcaster populates BOTH spell (arcane) and
    // meldshaping. Necrocarnate's level-only rule needs no stamp: every one of
    // its class levels counts (meldshaperLevelOnlyLevels).
    const meldadv = detectMeldshapingAdvancement(entry.className, entry.classId, level);
    if (meldadv) {
      entry.meldshapingAdvancesLevels = meldadv.levels;
      entry.meldshapingAdvancingLevels = meldadv.advancingLevels;
    }
    if (kept) {
      // Preserve user-pinned target overrides on re-apply (advancesTargets
      // / advancementSlots may have been manually selected by the user
      // later via UI). For perLevelChoice PrCs we preserve slots whose
      // prcLevel is still within the new advancingLevels list and
      // discard the rest (e.g. user dropped UM from L5 → L3, slots at
      // L4+ disappear).
      if (kept.advancesTargets) entry.advancesTargets = kept.advancesTargets;
      // ⚠ Carry the PROMOTION forward, not just the slots (report rmtbrjgj4,
      // fixed 2026-09-01).
      //
      // `entry` is rebuilt from scratch on every re-apply, so its
      // `perLevelChoice` reflects only what the class DECLARES in its
      // advancement spec. Ultimate Magus declares it; Mystic Theurge,
      // Archmage, Loremaster and Eldritch Knight do NOT — they are promoted to
      // per-level allocation at runtime by promoteAdvancerIfAmbiguous, once a
      // second eligible target appears.
      //
      // So gating slot preservation on `entry.perLevelChoice` silently dropped
      // the slots for exactly the promoted ones: the flag was false on the new
      // entry, the saved allocation was discarded, and the re-promotion that
      // followed re-seeded every slot to its default. A player who had put
      // three Mystic Theurge levels into Wizard and two into Sorcerer got all
      // five reset to the default pair on the next level-up. Reproduced in the
      // browser (Bard 4 / Sorcerer 2 / Cleric 3 / MT 4 → hand-allocate → apply
      // MT 5 → allocation gone).
      //
      // Read `kept.perLevelChoice` because that is where the runtime promotion
      // lives; `perLevelAuto` rides along so the UI still knows the promotion
      // was automatic rather than declared. Only while the class still
      // advances at this level: below its first advancing level it has no
      // advancingLevels, so there is nothing to allocate (and seeding slots
      // from a missing list threw).
      if (kept.perLevelChoice && adv) {
        entry.perLevelChoice = true;
        if (kept.perLevelAuto) entry.perLevelAuto = true;
      }
      if (kept.advancementSlots && entry.perLevelChoice) {
        // Slots outside the new advancingLevels list are dropped (the player
        // lowered the PrC's level). An advancer always carries
        // advancingLevels; fall back to keeping everything rather than
        // wiping the allocation if it is somehow absent.
        const keep = Array.isArray(entry.advancingLevels)
          ? new Set(entry.advancingLevels) : null;
        entry.advancementSlots = keep
          ? kept.advancementSlots.filter(s => keep.has(s.prcLevel))
          : kept.advancementSlots;
      }
      // Same for the invocation pillar (matters once we extract more
      // than one invocation-using base class).
      if (kept.invocationAdvancesTarget) {
        entry.invocationAdvancesTarget = kept.invocationAdvancesTarget;
      }
      if (kept.mysteryAdvancesTarget) {
        entry.mysteryAdvancesTarget = kept.mysteryAdvancesTarget;
      }
      if (kept.meldshapingAdvancesTarget) {
        entry.meldshapingAdvancesTarget = kept.meldshapingAdvancesTarget;
      }
      // The player's per-level picks survive a re-apply; seedMeldshapingSlots then
      // drops levels the PrC no longer has and re-defaults a pick whose class left.
      if (Array.isArray(kept.meldshapingSlots)) {
        entry.meldshapingSlots = kept.meldshapingSlots.map(s => Object.assign({}, s));
      }
    }
    // Seed advancementSlots for new perLevelChoice entries (or freshly
    // re-added slots after a level bump). Defaults each slot to the
    // first eligible target of the appropriate style; the user can
    // change via the chip-list UI.
    if (entry.perLevelChoice && Array.isArray(entry.advancingLevels)) {
      seedAdvancementSlots(entry);
    }
    // Not saved: a loaded entry reads as stamped at its own level.
    entry._stampLevel = level;
  }

  // The choices an advancer's entry carries (targets, per-level allocation), as
  // stampAdvancement reads them from `prev`, with the choices of the class's OTHER
  // gestalt entries filling whatever `base` lacks. A Side B entry was stamped at its own
  // levels (it only ever speaks for the class alone), so its slot for its Nth level is
  // the class's slot for level N + (the class levels before it): its 1st is the class's
  // 4th when Side A holds three. Nothing `base` holds is overwritten.
  function withOtherSideChoices(base, raw, spans) {
    const out = {
      advancesTargets: base && base.advancesTargets,
      perLevelChoice: base && base.perLevelChoice,
      perLevelAuto: base && base.perLevelAuto,
      advancementSlots: base && Array.isArray(base.advancementSlots)
        ? base.advancementSlots.slice() : null,
      invocationAdvancesTarget: base && base.invocationAdvancesTarget,
      mysteryAdvancesTarget: base && base.mysteryAdvancesTarget,
      meldshapingAdvancesTarget: base && base.meldshapingAdvancesTarget,
      meldshapingSlots: base && Array.isArray(base.meldshapingSlots)
        ? base.meldshapingSlots.slice() : undefined,
    };
    for (const [other, os] of spans) {
      if (other === raw || os.primary !== raw) continue;
      if (!out.advancesTargets && other.advancesTargets) {
        out.advancesTargets = other.advancesTargets.slice();
      }
      if (!out.perLevelChoice && other.perLevelChoice) {
        out.perLevelChoice = true;
        out.perLevelAuto = other.perLevelAuto;
      }
      if (Array.isArray(other.advancementSlots)) {
        out.advancementSlots = out.advancementSlots || [];
        const held = new Set(out.advancementSlots.map(x => x.prcLevel));
        for (const slot of other.advancementSlots) {
          const at = slot.prcLevel + os.from - 1;
          if (held.has(at)) continue;
          out.advancementSlots.push(Object.assign({}, slot, {
            prcLevel: at, targets: (slot.targets || []).slice() }));
          held.add(at);
        }
      }
      if (!out.invocationAdvancesTarget && other.invocationAdvancesTarget) {
        out.invocationAdvancesTarget = other.invocationAdvancesTarget;
      }
      if (!out.mysteryAdvancesTarget && other.mysteryAdvancesTarget) {
        out.mysteryAdvancesTarget = other.mysteryAdvancesTarget;
      }
      if (!out.meldshapingAdvancesTarget && other.meldshapingAdvancesTarget) {
        out.meldshapingAdvancesTarget = other.meldshapingAdvancesTarget;
      }
      if (!out.meldshapingSlots && Array.isArray(other.meldshapingSlots)) {
        out.meldshapingSlots = other.meldshapingSlots.slice();
      }
    }
    return out;
  }

  // Keep every class's advancement stamped at its class level. A class's level moves
  // without the class being applied when its entry on the other gestalt side is added,
  // re-levelled or removed, or gestalt is switched; this re-stamps the entry that speaks
  // for it (withOtherSideChoices brings the other entry's allocation along). Idempotent:
  // a class already stamped at its level is skipped, and a loaded class on both sides is
  // re-stamped once, to the values its save already holds. Model only, no field written.
  // An advancer whose class now declares a per-track schedule but whose entry
  // carries none: a save made by a sheet that predates per-track schedules (or
  // against a DB that did), which credits every track the one shared count.
  // syncClassStamps re-stamps it once, its choices carried, like a level move.
  function lacksPerTrackStamp(e) {
    if (!e.advancesTypes || e.advancingLevelsByType || e.advancesOneOf) return false;
    const spec = getAdvancementSpec(e.className);
    return !!(spec && spec.nonAdvancingLevelsByType);
  }
  function syncClassStamps() {
    const spans = currentSpans();
    for (const raw of entryPool()) {
      const s = spans.get(raw);
      if (!s || s.primary !== raw) continue;
      if (!raw.classId || raw.racialHD || raw._unhydrated) continue;
      const have = raw._stampLevel != null ? raw._stampLevel : raw.level;
      if (have === s.total && !lacksPerTrackStamp(raw)) continue;
      if (s.count > 1) stampAdvancement(classView(raw), s.total, withOtherSideChoices(raw, raw, spans));
      else stampAdvancement(raw, s.total, raw);
    }
  }

  // A class's level-driven pieces, at its class level now: its Special Abilities rows,
  // the Class Features fields it fills, its Spells sub-tab and its incarnum counts. For a
  // class whose level moved without the class being applied: its levels on the other
  // gestalt side were removed, or gestalt was switched. refreshAllSpellTabs (the caller
  // runs it) then brings the spell levels and every pillar through.
  function resyncClassLevel(className) {
    const k = String(className || '').toLowerCase();
    const e = classPool().find(c => classKeyOf(c) === k);
    if (!e || !e.classId || e.racialHD || e._unhydrated) return;
    const lvl = e.level;
    populateSpecialAbilities(e.className, dedupSpecials(levelsUpTo(e.classId, lvl)));
    populateClassFeaturesTab(e.className, lvl, e.classId);
    ensureCasterTab(e.className, lvl, e.classId);
    if (INCARNUM_CLASSES.has(e.className)) populateIncarnumCounts(e.className, lvl, e.classId);
  }

  function applyToSheet(typedName, levelStr, panel) {
    const cls = lookupClass(typedName);
    const level = parseInt(levelStr, 10);
    if (!cls || !level || level < 1) {
      flashPanel(panel, 'Pick a class and a valid level first.', '#a66');
      return;
    }

    // Variant ⇄ base mutual exclusion — a variant class replaces its base,
    // so block holding both (or two variants of the same base) and tell the
    // user which class to remove first.
    const conflict = findVariantConflict(cls.class);
    if (conflict) {
      const msg = conflict.kind === 'base'
        ? `${cls.class} is a variant of ${conflict.other} — remove ${conflict.other} first (a variant replaces its base class).`
        : conflict.kind === 'variant'
          ? `${conflict.other} is a variant of ${cls.class} — remove ${conflict.other} first (you already have its variant).`
          : `${cls.class} and ${conflict.other} are both variants of the same class — remove ${conflict.other} first (one variant at a time).`;
      flashPanel(panel, msg, '#a66');
      return;
    }

    // Update the multiclass state: replace existing entry for this class,
    // or push a new one. Aggregates (BAB, saves, char-class, total level)
    // are then recomputed across the full pickedClasses list. Gestalt routes
    // the entry to the active side (`arr`); non-gestalt is always Side A.
    const arr = gestalt ? sideArray(activeSide) : pickedClasses;
    // A custom class of this name on the other side (the DB has since gained the
    // name): one class has one definition, so the custom one is switched first, on
    // both sides at once (its chip's "use DB class", convertCustomToDb).
    const otherCustom = gestalt ? customEntries(cls.class).find(e => !arr.includes(e)) : null;
    if (otherCustom) {
      flashPanel(panel, `${otherCustom.className} is a custom class on the other side: switch it ` +
        'to the DB\'s class with "use DB class" on its chip first.', '#a66');
      return;
    }
    const existingIdx = findClassEntry(cls.class, arr);
    const entry = {
      className: cls.class,
      level: level,
      classId: cls.class_id,
      // `source` is the brittle-id escape hatch on save/load round-trip.
      // entry.id renumbers on every DB rebuild (rebuilds insert/move
      // entries → auto-increment shifts), so an old save's classId can
      // resolve to the WRONG class (e.g. id 2404 was Sha'ir before
      // the 2026-05-18 Gen+template rebuild, is Mountebank after).
      // loadData looks up by name+source first, then version, then id.
      source: cls.source,
      version: cls.version,
      prog: {
        bab:  cls.bab_progression,
        fort: cls.fort_progression,
        ref:  cls.ref_progression,
        will: cls.will_progression,
      },
    };
    // Capture the previous entry's monster-class extensions BEFORE
    // the replace below so applyMonsterClassExtensions can diff
    // against them (re-applying Ogre 2 → Ogre 3 only adds the new
    // L3 changes, not the full L1..L3 stack again).
    const prev = (existingIdx >= 0) ? arr[existingIdx] : null;
    // A custom class of this name (the DB has since gained it) is replaced where it
    // stands, and its own class-skill list goes with it.
    if (prev && prev.custom) removeClassSkills(prev.className);
    const prevMonsterExt = prev ? prev.monsterExt : null;
    // Its level too: an entry that recorded no extensions (an older save) is
    // re-applied by inferring what it wrote at that level.
    const prevLevel = prev ? prev.level : null;
    // The starting racial package is applied ONCE, not per level — carrying
    // the previous record forward is what stops a re-apply (Ogre 2 → Ogre 3)
    // from adding the racial ability adjustments a second time.
    const prevMonsterRacial = prev ? prev.monsterRacial : null;
    // A casts-as choice (Drider's cleric / sorcerer / wizard) is made once, at 1st level.
    if (prev && prev.castsAsChoice && !entry.castsAsChoice) entry.castsAsChoice = prev.castsAsChoice;
    // A dormant class stays dormant at its new level (a correction, or levels it had): only
    // its chip wakes it. Its features and skills below are then held back like its numbers.
    if (prev && prev.dormant) {
      entry.dormant = true;
      if (prev.recalled) entry.recalled = true;
    }
    const featuresLive = !entry.dormant || !!entry.recalled;
    // Placed BEFORE its advancement is stamped, so a class on both gestalt sides is
    // stamped at its class level: the levels this side holds plus the other side's.
    if (existingIdx >= 0) arr[existingIdx] = entry;
    else arr.push(entry);
    const spansNow = currentSpans();
    const span = spansNow.get(entry);
    if (span && span.count > 1 && span.primary !== entry) {
      // The other side's entry speaks for the class (classSpansOf). This one's stamps
      // are its own levels', read only if it comes to stand alone; the class is
      // re-stamped just below.
      stampAdvancement(entry, level, prev);
    } else if (span && span.count > 1) {
      // This entry now speaks for a class the other side already held: that side's
      // choices come along rather than being reset to defaults.
      stampAdvancement(poolMember(entry), span.total, withOtherSideChoices(prev, entry, spansNow));
    } else {
      stampAdvancement(entry, level, prev);
    }
    // The other side's entry, when it speaks for the class, now has more levels.
    syncClassStamps();
    // The class as everything below sees it: its class level, all sides together.
    const asClass = poolMember(entry);
    const classLevel = asClass.level;

    // Apply Savage-Species-style monster-class extensions: per-level
    // ability score bumps land in the Template column, natural armor
    // in #ac-natural, size in #char-size. Diffed against the entry's
    // previous extensions so re-apply at a higher level only adds
    // the new levels. No-op for non-monster classes. A monster class on both
    // gestalt sides is carried by one entry at its class level (see
    // getMonsterClassExtensions), so the other side's entry is re-owned too.
    // Not for a dormant class with its features set aside: its table's creature numbers
    // are features (afterDormancyChange took them back and dropped the record).
    if (featuresLive) applyMonsterClassExtensions(entry, prevMonsterExt, prevLevel);
    syncSplitMonsterExtensions();
    // And the STARTING racial package (creature type, racial ability
    // adjustments, movement modes, languages) — level-independent, so it
    // carries the previously-applied record forward instead of re-diffing.
    // Once for the class: when the other gestalt side's entry already took
    // it, this one does not take it again.
    const otherSide = gestalt ? (arr === pickedClasses ? pickedClassesB : pickedClasses) : [];
    const twin = otherSide[findClassEntry(cls.class, otherSide)];
    if (!(twin && twin.monsterRacial && !prevMonsterRacial)) {
      applyMonsterClassRacialTraits(entry, prevMonsterRacial);
    }
    const totals = applyAggregatesToSheet();
    renderClassList();

    // Cumulative class features into Special Abilities, tagged per-class
    // so re-applying the same class (different level) refreshes only its
    // own entries, leaving other classes' (and the race's) entries alone.
    // At the CLASS level: on a gestalt class on both sides, the levels of both.
    const cumulative = dedupSpecials(levelsUpTo(cls.class_id, classLevel));
    populateSpecialAbilities(cls.class, cumulative);

    // Tick class-skill checkboxes (idempotent on re-apply), then point the
    // checkbox at the current class + stamp prior-class markers. A dormant class gives
    // no class skills (recalled or not: class skills are not class features).
    if (!entry.dormant) applyClassSkills(cls.class);
    reconcileCurrentClassSkills();

    // Auto-populate the Class Features tab (turn-undead, rage, etc.) for
    // classes whose features map onto existing UI fields. Only fills
    // empty fields, so user customizations on re-apply survive.
    if (featuresLive) populateClassFeaturesTab(cls.class, classLevel, cls.class_id);

    // If the class has spellcasting at this level (paladin L4+, wizard L1+,
    // etc.), or uses a spell-adjacent subsystem with its own Spells sub-tab
    // — psionics (Psion/Wilder/…), maneuvers (Crusader/Warblade/Swordsage),
    // invocations (Warlock), vestige binding (Binder), or shadowcasting
    // (Shadowcaster) — ensure the appropriate Spells sub-tab exists and is
    // populated. No tab is created when the class doesn't grant spell access
    // at this level (e.g. paladin L1-3) — per the user's "0 or more, not
    // none" rule.
    // A dormant class's tab is kept as it stands (syncDormantMarks), and one it never had
    // is not made.
    const casterPanel = featuresLive ? ensureCasterTab(cls.class, classLevel, cls.class_id) : null;

    // Incarnum meldshapers (Totemist/Incarnate/Soulborn) have no Spells
    // sub-tab — their soulmelds live on the Equipment tab — so copy the
    // class_table's per-level soulmeld / essentia / chakra-bind counts
    // into the Equipment tab's soulmeld counter fields.
    if (featuresLive && INCARNUM_CLASSES.has(cls.class)) {
      populateIncarnumCounts(cls.class, classLevel, cls.class_id);
    }

    // Refresh effective spell levels in case this class is an advancer
    // (Eldritch Knight, Mystic Theurge, …) or in case the just-applied
    // class is the new target of a previously-applied advancer.
    refreshAllSpellTabs();

    // Push class-granted spells (Sand Shaper's Desert Insight, etc.)
    // into the target panel's Known list as freebies. See
    // class-spell-additions.js for the catalog. Routes to the first
    // advancement target when the class is an advancer, or to the
    // class's own panel when it's a native caster. At the class level.
    if (featuresLive) applyClassSpellAdditions(asClass);

    // Trigger the orchestrator's recalc if available.
    if (typeof window.recalcAll === 'function') {
      try { window.recalcAll(); } catch (e) { /* non-fatal */ }
    }

    // Notify cross-module listeners that the applied-class set changed.
    // Used by: app.js (CharacterHistory reconstruction), companion.js
    // (progression-panel refresh + comp-type auto-default). Single
    // dispatch point fired from BOTH applyClass and removeClass.
    try {
      document.dispatchEvent(new CustomEvent('classes-changed', {
        detail: { state: pickedClasses.slice() },
      }));
    } catch (e) { /* non-fatal */ }

    const tabNote = casterPanel ? ' + Spells tab' : '';
    const advParts = [];
    // What the CLASS advances: on a class on both gestalt sides, the entry that
    // speaks for it (asClass), not this side's levels.
    if (asClass.advancesTargets && asClass.advancesTargets.some(t => t)) {
      advParts.push(asClass.advancesTargets.filter(Boolean).join(' + '));
    } else if (asClass.advancesTypes && asClass.advancesTypes.length) {
      const want = asClass.advancesOneOf
        ? asClass.advancesOneOf.join(' or ') : asClass.advancesTypes.join('+');
      advParts.push(`${want} caster — no target found`);
    }
    // ToB IL-advancers (RKV / JPM / MoN) are all-target — they add their
    // full level to EVERY martial adept's IL — so the note names no
    // single class.
    if (getManeuverAdvancementSpec(cls.class)) {
      const hasBase = classPool().some(e => MARTIAL_ADEPT_CLASSES.has(e.className));
      advParts.push(hasBase
        ? 'initiator level'
        : 'initiator level — no martial adept class');
    }
    if (asClass.invocationAdvancesTarget) {
      advParts.push(`${asClass.invocationAdvancesTarget} invocations`);
    } else if (asClass.invocationAdvancesLevels) {
      advParts.push(`invocations — no invoker base found`);
    }
    if (asClass.mysteryAdvancesTarget) {
      advParts.push(`${asClass.mysteryAdvancesTarget} mysteries`);
    } else if (asClass.mysteryAdvancesLevels) {
      advParts.push(`mysteries — no mystery base found`);
    }
    if (asClass.meldshapingAdvancesTarget) {
      advParts.push(asClass.meldshapingAdvancesLevels
        ? `${asClass.meldshapingAdvancesTarget} meldshaping`
        : `${asClass.meldshapingAdvancesTarget} meldshaper level`);
    } else if (asClass.meldshapingAdvancesLevels || meldshaperLevelOnlyLevels(asClass)) {
      advParts.push(`meldshaping — no meldshaper base found`);
    }
    const advNote = advParts.length ? ` (advances ${advParts.join(', ')})` : '';
    const summarySpans = currentSpans();
    const summary = pickedClasses
      .map(e => entryLabel(e, summarySpans)).join(' / ');
    flashPanel(panel,
      `Classes: ${summary} → BAB +${totals.bab}, ` +
      `Fort +${totals.fort}, Ref +${totals.ref}, Will +${totals.will}` +
      (cumulative.length ? ` (+${cumulative.length} ${cls.class} features)` : '') +
      tabNote + advNote,
      '#7a9');
  }

  // ============================================================
  // Class → Spells-tab integration
  // ============================================================

  // Offset between spells_per_day_json[i] and the actual spell level.
  // ALWAYS 0 now: the DB normalizes every class's spells_per_day to a full
  // 10-column array indexed by ABSOLUTE spell level (0..9), dead levels = "-"
  // (DB project: normalize_schema._normalize_spell_columns, 2026-07-13). So
  // array[i] IS spell level i — no per-class offset, no query, no length
  // heuristic. This retired the whole offset-guessing mess (and the classes it
  // silently mis-shelved: Dread Necromancer, Death Delver, Magewright). The
  // function is kept so callers stay unchanged; a stale un-normalized DB (all
  // arrays would then start at their min level) is the only thing this would
  // mis-handle, which the DB build gate prevents.
  function getSpellLevelOffset(_className, _spdLength) {
    return 0;
  }

  // Returns { spd, sk } at the given level if the class grants any spell
  // slots (including 0-base slots — paladin L4 has [0, null,...] which
  // counts), else null. Per the user's spec: "0 or more spell slots,
  // not none" — `none` meaning the array entry is null/undefined.
  function getSpellcastingDataAtLevel(classId, classLevel) {
    const row = levelData(classId, classLevel);
    if (!row) return null;
    const spd = parseJsonArray(row.spells_per_day_json);
    // spells_per_day can be a STRING for advancer PrCs (Durthan
    // stores "+1 level of existing spellcasting class" verbatim).
    // Calling `.some()` on a string throws — the same gotcha that
    // bit updatePreview earlier (see comment at the preview-panel
    // code site). For advancer rows, the class has no native
    // spellcasting data of its own; return null so the picker
    // doesn't try to create a panel for it.
    if (!spd || !Array.isArray(spd) || !spd.length) return null;
    // A "real" slot is a NUMBER (including 0 — Paladin L4 is [0,…] and can
    // cast with a high casting stat). Empty entries are dashes ("-"/"—")
    // or null. So a class that only gains spells LATER (Paladin 1-3, all
    // dashes) opens no casting tab until it actually has slots.
    const hasAny = spd.some(n => typeof n === 'number');
    if (!hasAny) return null;
    const sk = parseJsonArray(row.spells_known_json);
    return { spd, sk: Array.isArray(sk) ? sk : null };
  }

  // The class a casting panel casts as, DERIVED from live state, so it holds for
  // panels saved long before anyone asked and after any reload: the class whose
  // panel it is, or the class a casting source (a monster class's casts-as, a
  // race's "casts as") casts as. Never the apply-time data-casts-as-class
  // marker, which is not saved (round 7 review: a reloaded psionic Mind
  // Flayer panel lost it). Null for a hand-added panel nothing owns. (Report
  // rmx5yirhw-3dmi: the power picker's '+ Known' filed a multi-level power at
  // its LOWEST level, so a psion's Mind Blank, Personal landed under 6th at
  // 11 PP; it now files at the panel's own class.)
  function classForCasterPanel(panel) {
    if (!panel || !panel.dataset) return null;
    const type = panel.dataset.casterType;
    if (!type) return null;
    for (const e of classPool()) {
      if (e.className && findExistingCasterPanel(type, e.className) === panel) return e.className;
    }
    for (const s of castingSources()) {
      if (s.casterType !== type) continue;
      if (s.panel === panel || findExistingCasterPanel(type, s.className) === panel) return s.className;
    }
    return panel.dataset.racialAsClass || panel.dataset.castsAsClass || null;
  }

  // Find an existing caster panel whose notes start with the class name
  // (case-insensitive). Used for tab dedup so re-applying the same
  // class at a different level updates rather than duplicates.
  function findExistingCasterPanel(type, className) {
    const panels = document.querySelectorAll(
      `#spells-content [data-caster-type="${type}"]`
    );
    const needle = className.toLowerCase();
    for (const p of panels) {
      const notes = p.querySelector('.caster-notes')?.value?.trim().toLowerCase() || '';
      if (notes === needle || notes.startsWith(needle + ' ') ||
          notes.startsWith(needle + ':')) {
        return p;
      }
    }
    return null;
  }

  // Push class-granted spells (Sand Shaper's Desert Insight, etc.)
  // into the target panel's Known list as freebies. Looks up the
  // class in ClassSpellAdditions; for each applicable feature,
  // appends each spell to its level's Known list with a
  // `{ freebie: true, source }` flag. Idempotent — skips spells
  // already present at that level in the target panel.
  function applyClassSpellAdditions(entry) {
    if (typeof ClassSpellAdditions === 'undefined') return;
    if (typeof Spells === 'undefined' ||
        typeof Spells.addKnownSpell !== 'function') return;
    const features = ClassSpellAdditions.applicableFeatures(
      entry.className, entry.level);
    if (!features.length) return;
    // Per Sandstorm (Desert Insight) and the RAW pattern for "adds X
    // spells to your spell list" features: the spells expand EVERY
    // spellcasting class the character has, not just the one the
    // granting class advances. For a Wizard 5 / Cleric 3 / Sand
    // Shaper 1, Desert Insight adds L1 desert spells to both the
    // Wizard's Spellbook AND the Cleric's Known list, each capped
    // at that panel's own max castable level.
    //
    // Future-proofing: if a future class-feature has narrower scope
    // (e.g. "adds spells to your Wizard list only"), grow the
    // catalog entry to carry a `scope: "all-casters" | "own" |
    // "advancement-target"` field and switch behavior here. For now
    // every catalog entry is implicitly all-casters, matching RAW.
    const targetPanels = document.querySelectorAll(
      '#spells-content [data-caster-type="spellcasting"]');
    if (!targetPanels.length) return;  // no panel to push into yet
    for (const panel of targetPanels) {
      applyFeaturesToPanel(panel, features, entry.className);
    }
  }

  // Feat-granted spell access — the same idea as the class catalog, but
  // keyed on a feat the character has taken (Mother Cyst's necrotic cyst
  // spells). A feat has no level track, so holding it IS the threshold;
  // the per-panel max-castable cap still applies, so the higher-level
  // spells appear as the caster grows into them.
  //
  // Reconciles BOTH directions on every call: adds what the character's
  // feats grant, and strips rows sourced from a feat they no longer have
  // (retrained, renamed, removed). Idempotent, so it's safe on recalc.
  function syncFeatSpellAdditions() {
    if (typeof ClassSpellAdditions === 'undefined' ||
        typeof ClassSpellAdditions.featNames !== 'function') return;
    if (typeof Spells === 'undefined' ||
        typeof Spells.addKnownSpell !== 'function') return;
    const hasFeat = (typeof Feats !== 'undefined' && Feats.hasFeat)
      ? Feats.hasFeat : null;
    if (!hasFeat) return;

    const held = ClassSpellAdditions.featNames().filter(n => hasFeat(n));
    // Strip rows granted by a catalog feat the character no longer holds.
    const heldPrefixes = held.map(n => (n + ' — ').toLowerCase());
    let removed = 0;
    for (const row of document.querySelectorAll(
           '#spells-content .sc-known-row[data-freebie="1"]')) {
      const src = (row.dataset.source || '').toLowerCase();
      const fromCatalogFeat = ClassSpellAdditions.featNames()
        .some(n => src.startsWith((n + ' — ').toLowerCase()));
      if (!fromCatalogFeat) continue;                       // class-granted — leave alone
      if (heldPrefixes.some(p => src.startsWith(p))) continue;
      row.remove(); removed++;
    }
    const panels = document.querySelectorAll(
      '#spells-content [data-caster-type="spellcasting"]');
    for (const featName of held) {
      const features = ClassSpellAdditions.getFeatFeatures(featName);
      if (!features.length) continue;
      for (const panel of panels) applyFeaturesToPanel(panel, features, featName);
    }
    if (removed > 0 && typeof Spells.recalc === 'function') {
      try { Spells.recalc(); } catch (e) { /* non-fatal */ }
    }
  }

  // Compute the panel's max castable level (highest level with at
  // least one of base/domain/specialist slots > 0), then push every
  // applicable feature's spells into the panel's Known list, capped
  // at that level. Per PHB & Sandstorm: class features that "add
  // spells to your spell list" only confer access to spell levels
  // the caster can already cast. Without this cap, Sand Shaper L1
  // (entering at Sha'ir CL 3 → max castable L2) would inject L3-L9
  // Desert Insight spells the character can never cast.
  function applyFeaturesToPanel(panel, features, className) {
    let maxCastable = 0;
    for (let i = 9; i >= 0; i--) {
      const perDay = parseInt(
        panel.querySelector(`.sc-per-day[data-lvl="${i}"]`)?.value || '0',
        10);
      const domain = parseInt(
        panel.querySelector(`.sc-domain-slots[data-lvl="${i}"]`)?.value || '0',
        10);
      const specialist = parseInt(
        panel.querySelector(`.sc-specialist-slots[data-lvl="${i}"]`)?.value || '0',
        10);
      if ((perDay + domain + specialist) > 0) { maxCastable = i; break; }
    }
    for (const feature of features) {
      const source = `${className} — ${feature.featureName}`;
      for (const [lvlStr, spells] of Object.entries(feature.spellsByLevel || {})) {
        const lvl = parseInt(lvlStr, 10);
        if (isNaN(lvl) || lvl < 0 || lvl > 9) continue;
        // Skip freebie levels above this panel's current max access.
        if (lvl > maxCastable) continue;
        const listEl = panel.querySelector(
          `.sc-known-list[data-lvl="${lvl}"]`);
        if (!listEl) continue;
        // Dedup: skip if a row with the same name already exists at
        // this level (regardless of freebie flag — don't double-add).
        const existing = new Set(
          [...listEl.querySelectorAll('.sc-known-name')]
            .map(el => (el.value || '').trim().toLowerCase())
        );
        for (const name of spells) {
          if (existing.has(name.toLowerCase())) continue;
          Spells.addKnownSpell(listEl, lvl, name,
            { freebie: true, source });
          existing.add(name.toLowerCase());
        }
      }
    }
  }

  // Inverse of applyClassSpellAdditions — strips any freebie rows
  // sourced from this class out of every spellcasting panel's Known
  // list. Called from removeClass to keep the panels in sync when a
  // class is removed. The Known counter refreshes via the
  // sc-known-remove handler each row already carries… but those
  // handlers fire on user-initiated clicks; here we're removing
  // nodes directly, so we explicitly trigger Spells.recalc() at
  // the end to refresh per-level counters.
  function removeClassGrantedSpells(className) {
    const prefix = (className + ' — ').toLowerCase();
    const rows = document.querySelectorAll(
      '#spells-content .sc-known-row[data-freebie="1"]');
    let removed = 0;
    for (const row of rows) {
      const src = (row.dataset.source || '').toLowerCase();
      if (src.startsWith(prefix)) { row.remove(); removed++; }
    }
    if (removed > 0 && typeof Spells !== 'undefined' &&
        typeof Spells.recalc === 'function') {
      // Re-run the spellcasting recalc to refresh counters / DCs /
      // slot tracking after the rows disappeared.
      try { Spells.recalc(); } catch (e) { /* non-fatal */ }
    }
  }

  // Clear Class Features tab fields (Turn/Rebuke per-day, Rage
  // counts, etc.) that were auto-filled by populateClassFeaturesTab
  // for this class. Identifies via the `data-from-class` marker
  // setIfEmpty stamps on each filled field. User edits clear the
  // marker via the input listener wired in setIfEmpty, so manually-
  // customized values are preserved across class removal.
  function removeAutoFilledClassFeatureFields(className) {
    const escaped = String(className).replace(/"/g, '\\"');
    const fields = document.querySelectorAll(
      `[data-from-class="${escaped}"]`);
    for (const el of fields) {
      // A monster class's size is given back by removeMonsterClassExtensions (to the
      // race's size). Blanking it here left the size select empty.
      if (el.id === 'char-size') continue;
      // Same for the race a monster class filled in: removeMonsterClassRacialTraits gives
      // it back through the race picker, which takes back the ability adjustments it
      // wrote. Blanking it here first left those adjustments behind (RQ42).
      if (el.id === 'char-race') continue;
      el.value = '';
      delete el.dataset.fromClass;
      // Notify any downstream listeners (recalcAll, etc.) that the
      // value changed. Dispatch via the document path so the
      // existing input delegation picks it up.
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function ensureCasterTab(className, classLevel, classId) {
    if (typeof Spells?.addCaster !== 'function') return null;
    const sc = getSpellcastingDataAtLevel(classId, classLevel);
    if (sc) {
      const offset = getSpellLevelOffset(className, sc.spd.length);
      return upsertSpellcastingPanel(className, classLevel, sc, offset);
    }
    if (PSIONIC_CLASSES.has(className)) {
      const panel = ensureSimpleCasterTab('psionics', className, classLevel, {
        // Manifester Level is deliberately NOT seeded here, for the same
        // reason as the invocation path below: refreshAllPsionicTabs (fired
        // from refreshAllSpellTabs at the end of applyClass) owns the field
        // so it can write the EFFECTIVE level and tag it data-from-class.
        // A createData seed lands UNTAGGED, and the setter's
        // respect-user-edits guard would then refuse to advance it — which
        // is the second reason psionic advancement never showed up, on top
        // of the pillar not existing at all.
        levelSelectors: ['.psi-manifester-level'],
      });
      if (panel) populatePsionicPanelCounts(panel, className, classLevel, classId);
      return panel;
    }
    if (MARTIAL_ADEPT_CLASSES.has(className)) {
      const panel = ensureSimpleCasterTab('maneuvers', className, classLevel, {
        levelSelectors: ['.tom-init-level'],
      });
      // M2 (2026-05-16 play-feel pass): auto-populate the ToB count
      // fields (Initiator Level / Maneuvers Known / Maneuvers Readied
      // / Stances Known) from the class_table's `columns` block. Same
      // setIfEmpty pattern as populateClassFeaturesTab — only fills
      // blank fields, tags with data-from-class so removeClass strips,
      // user edits clear the marker via event.isTrusted listener.
      if (panel) populateManeuverPanelCounts(panel, className, classLevel);
      return panel;
    }
    // Spell-adjacent subsystems with their own Spells sub-tab type but
    // no spells_per_day progression: Warlock → invocations, Binder →
    // vestige binding, Shadowcaster → shadowcasting. Same auto-create-
    // and-level-sync contract as psionics/maneuvers above. The level
    // seeds the relevant "caster/binder/invoker level" field; available
    // class_table count columns are prefilled (M2-style) where present.
    if (INVOCATION_USING_CLASSES.has(className)) {
      const panel = ensureSimpleCasterTab('invocations', className, classLevel, {
        // Caster Level is deliberately NOT seeded here: refreshAllInvocation
        // Tabs (fired from refreshAllSpellTabs at the end of applyClass)
        // owns the field so it can write the EFFECTIVE level and tag it
        // data-from-class. A createData seed would land untagged, and the
        // setter's respect-user-edits guard would then refuse to advance it.
        createData: { invoClass: className },
        levelSelectors: ['.invo-caster-level'],
      });
      if (panel) populateInvocationPanelCounts(panel, className, classLevel, classId);
      return panel;
    }
    if (VESTIGE_USING_CLASSES.has(className)) {
      const panel = ensureSimpleCasterTab('binding', className, classLevel, {
        createData: { binderLevel: classLevel },
        levelSelectors: ['.bind-level'],
      });
      if (panel) populateBinderPanelCounts(panel, className, classLevel, classId);
      return panel;
    }
    if (MYSTERY_USING_CLASSES.has(className)) {
      return ensureSimpleCasterTab('shadowcaster', className, classLevel, {
        // Mystery counts aren't class_table columns (mysteries-known is a
        // per-level formula in the class text), so Caster Level is all we
        // push — and it's NOT seeded via createData for the same reason as
        // the invocations branch: refreshAllMysteryTabs owns it so Master
        // of Shadow / Noctumancer levels actually raise it.
        levelSelectors: ['.sh-caster-level'],
      });
    }
    return null;
  }

  // Parse a single entry from spells_per_day_json. Cleric (and other
  // domain casters) store entries as the string "N+M" — N base slots
  // plus M domain/specialist slot. Returns { base, bonus } where bonus
  // covers domain (Cleric) or specialist (Wizard) extras.
  function parseSlotEntry(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') return { base: raw, bonus: 0 };
    const s = String(raw).trim();
    const m = s.match(/^(\d+)\s*\+\s*(\d+)$/);
    if (m) return { base: parseInt(m[1], 10), bonus: parseInt(m[2], 10) };
    const n = parseInt(s, 10);
    if (!isNaN(n)) return { base: n, bonus: 0 };
    return null;
  }

  // "Knows-whole-list" casters have no per-level Spells Known table in
  // their source (they know every spell on their list of any castable
  // level, with whatever advanced-learning rules apply). For these we
  // skip the spells-known auto-fill and prefill the notes with the
  // canonical "knows everything" reminder so the user understands why
  // the Known column stays blank.
  // Sha'ir DOES have a per-level Spells Known table (Dragon Compendium
  // Table 2-12) — the gen-retrieval mechanic interacts with it but
  // doesn't replace it, so Sha'ir is handled as a normal spontaneous
  // caster. The classes below have no per-level Spells Known table in
  // their source (they know every spell on their list of any castable
  // level); for them we prefill the panel notes so the user understands
  // why the Known column stays blank.
  const KNOWS_WHOLE_LIST_NOTES = {
    'Beguiler': "Beguiler — knows every spell on the beguiler spell list of any level she can cast (plus advanced learning).",
    'Warmage': 'Warmage — knows every spell on the warmage spell list of any level he can cast (plus advanced learning).',
    'Dread Necromancer': 'Dread Necromancer — knows every spell on the dread necromancer spell list of any level he can cast (plus advanced learning).',
    'Healer': 'Healer — knows every spell on the healer spell list of any level she can cast.',
    'Artificer': "Artificer — knows every infusion on the artificer infusion list of any level he can cast. Infusions imbue items/constructs only (not creatures) and NEVER ALLOW SAVING THROWS (DC column n/a).",
  };

  // M1 (2026-05-16 play-feel pass): classes that prepare spells from
  // their entire class list (no personal Known/spellbook). Toggling
  // off `showKnown` for these classes hides a column that's dead UI
  // for them. Wizard / Wu Jen / Assassin / Death Master / Archivist
  // keep both columns visible (spellbook IS their Known list).
  const PREPARES_FROM_WHOLE_LIST = new Set([
    'Cleric', 'Druid', 'Paladin', 'Ranger', 'Sohei', 'Urban Druid',
    'Apostle of Peace', 'Blackguard',
  ]);

  function upsertSpellcastingPanel(className, classLevel, sc, offset, targetPanel) {
    const notesText = KNOWS_WHOLE_LIST_NOTES[className] || className;
    const style = getCasterStyle(className);
    // Cross-class caster-level rule, if this class has one. `entry` is the
    // pool member for THIS class — the rule needs its own level and needs to
    // exclude itself from the "other classes" sum, so it works off the entry
    // rather than the bare className.
    const clEntry = classPool().find(e => e.className === className);
    const clRule = getCasterLevelRule(className);
    const clUseAlt = clRule && clRule.counts_alt
      && !!(clEntry && clEntry.clCountsAlt);
    const clCalc = clRule ? crossClassCasterLevel(clEntry, clRule, clUseAlt) : null;
    const clDeriv = clCalc
      ? casterLevelDerivation(clEntry, clRule, clCalc, clUseAlt) : '';
    // Spontaneous casters don't prepare — hide Prepared column by default.
    // Prepared-from-whole-list casters don't track a personal Known list —
    // hide Known column by default. Other prepared casters (Wizard /
    // Archivist / Beguiler-via-spellbook / etc.) show both.
    // Beguiler/Warmage/Dread Necromancer/Healer are 'spontaneous' style
    // AND knows-whole-list — both columns hidden makes the panel useless,
    // so we keep Known visible (so the user can override and add
    // advanced-learning picks) but hide Prepared.
    const showKnownDefault = !PREPARES_FROM_WHOLE_LIST.has(className);
    const showPreparedDefault = style !== 'spontaneous';
    const data = {
      name: className,
      notes: notesText,
      // Cross-class caster level, when the class carries a `caster_level_rule`
      // (Sublime Chord, Ur-Priest, Green Star Adept, Nar Demonbinder, Apostle
      // of Peace, Hierophant). `classLevel` is the caller's effectiveSpellLevel,
      // which is right for an ADVANCING PrC and wrong for these six — their CL
      // is arithmetic over other classes, so it seeded a Bard 8 / Sublime
      // Chord 5 at 5 instead of 13.
      //
      // Seeded, not forced: the field stays editable and persisted, and the
      // derivation renders beside it so a computed number is auditable rather
      // than something the player has to take on faith.
      casterLevel: (clCalc ? clCalc.total : classLevel),
      clRule: clRule || null,
      clDerivation: clDeriv,
      clAlt: !!clUseAlt,
      clAltLabel: (clRule && clRule.counts_alt_label) || '',
      clAltNote: (clRule && clRule.counts_alt_note) || '',
      ability: getKeyAbility(className) || '',
      // Set only when the class uses a different ability for bonus
      // spells than for DCs (Favored Soul / Spirit Shaman). Blank
      // for everyone else; recalc falls back to `ability` then.
      bonusAbility: getBonusSpellAbility(className) || '',
      maxLevel: 9,
      showKnown: showKnownDefault,
      showPrepared: showPreparedDefault,
    };
    let anyBonus = false;
    for (let i = 0; i < sc.spd.length; i++) {
      const lvl = offset + i;
      if (lvl < 0 || lvl > 9) continue;
      const v = parseSlotEntry(sc.spd[i]);
      if (v) {
        data[`perDay-${lvl}`] = v.base;
        if (v.bonus > 0 && lvl >= 1) {
          data[`domain-${lvl}`] = v.bonus;
          anyBonus = true;
        }
      }
      if (sc.sk) {
        const k = parseSlotEntry(sc.sk[i]);
        if (k) data[`known-${lvl}`] = k.base;
      }
    }
    // Enable domain access for clerics (and any class whose progression
    // has "N+M" entries — that "+M" is the domain/specialist slot).
    // Cleric is the canonical case; specialist wizards get +1 too but
    // the stored generic-wizard progression doesn't include it.
    if (anyBonus && className === 'Cleric') data.domainAccess = true;
    // Sha'ir: gen-retrieval gives access to spells from nine fixed
    // elemental and conceptual domains (Air, Chaos, Earth, Fire,
    // Knowledge, Law, Luck, Sun, Water) per Dragon Compendium. Domain
    // *spells* are retrievable; no granted power. Prefill the nine
    // entries so the domain-picker's spell-list info panels render
    // for the player without manual typing.
    if (className === "Sha'ir") {
      data.domainAccess = true;
      data.domains = [
        'Air', 'Chaos', 'Earth', 'Fire',
        'Knowledge', 'Law', 'Luck', 'Sun', 'Water',
      ].map(n => ({
        name: n,
        power: "Sha'ir — spells only, no granted power.",
      }));
    }

    // `targetPanel` overrides the find-by-name lookup — used by the manual
    // "follow a class" control, which points a panel the PLAYER created at a
    // class progression. Without it the fill would hunt for a panel named
    // after the class and create a second one.
    const existing = targetPanel || findExistingCasterPanel('spellcasting', className);
    if (existing) {
      updateSpellcastingPanel(existing, data, classLevel, sc.spd.length, offset);
      _stampNoSaveDc(existing, className);
      return existing;
    }
    Spells.addCaster('spellcasting', data);
    const fresh = findExistingCasterPanel('spellcasting', className);
    _stampNoSaveDc(fresh, className);
    return fresh;
  }

  // Set a panel-level data attribute when the applied class never
  // allows save DCs (Artificer). Spells.js reads this and displays
  // "—" instead of computing 10 + spell level + key-ability mod.
  function _stampNoSaveDc(panel, className) {
    if (!panel) return;
    if (getNoSaveDc(className)) {
      panel.dataset.noSaveDc = '1';
    } else {
      delete panel.dataset.noSaveDc;
    }
  }

  function updateSpellcastingPanel(panel, data, classLevel, spdLength, offset) {
    // Notes: only set if currently empty or matches a leading class name
    // (don't clobber user-added text like "Wizard — focused conjurer").
    const notes = panel.querySelector('.caster-notes');
    if (notes && !notes.value.trim()) {
      notes.value = data.notes;
      notes.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const cl = panel.querySelector('.sc-caster-level');
    if (cl) {
      cl.value = classLevel;
      cl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const ab = panel.querySelector('.sc-ability');
    if (ab && data.ability && !ab.value) {
      ab.value = data.ability;
      ab.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const bab = panel.querySelector('.sc-bonus-ability');
    if (bab && data.bonusAbility && !bab.value) {
      bab.value = data.bonusAbility;
      bab.dispatchEvent(new Event('change', { bubbles: true }));
    }
    // Clear the per-day/known fields IN THE CLASS'S RANGE first so that
    // re-applying at a lower level (e.g. Wizard 7 → Wizard 3) drops the
    // higher-level slots back to empty. Levels outside the class's range
    // (e.g. Bonus Spells from a multiclass other-source) are left alone.
    const lo = offset, hi = offset + spdLength - 1;
    for (let lvl = lo; lvl <= Math.min(9, hi); lvl++) {
      const pd  = panel.querySelector(`.sc-per-day[data-lvl="${lvl}"]`);
      const kn  = panel.querySelector(`.sc-known[data-lvl="${lvl}"]`);
      const dom = panel.querySelector(`.sc-domain-slots[data-lvl="${lvl}"]`);
      if (pd)  pd.value  = '';
      if (kn)  kn.value  = '';
      if (dom) dom.value = '';
    }
    // If the new data activates domain access on a tab that previously
    // didn't have it, flip the toggle so the column becomes visible.
    if (data.domainAccess) {
      const dt = panel.querySelector('.sc-domain-toggle');
      if (dt && !dt.checked) {
        dt.checked = true;
        dt.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    for (const key of Object.keys(data)) {
      const m = key.match(/^(perDay|known|domain)-(\d+)$/);
      if (!m) continue;
      const klass = m[1] === 'perDay' ? 'sc-per-day'
                  : m[1] === 'known'  ? 'sc-known'
                  : 'sc-domain-slots';
      const inp = panel.querySelector(`.${klass}[data-lvl="${m[2]}"]`);
      if (inp) {
        inp.value = data[key];
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    if (typeof Spells?.recalc === 'function') {
      try { Spells.recalc(); } catch (e) { /* non-fatal */ }
    }
  }

  // Create (or re-sync) a non-spellcasting caster sub-tab — psionics,
  // maneuvers, invocations, vestige binding, shadowcasting. These have
  // no spells_per_day slot table, so the sub-tab is keyed by class name
  // and the class level seeds a single "level" field per subsystem.
  //
  // opts:
  //   createData     — extra data keys merged into the addCaster() blob
  //                    on CREATE, so the panel opens with its level
  //                    field(s) pre-filled (e.g. { casterLevel } for
  //                    Warlock → buildInvocationsHTML).
  //   levelSelectors — panel input selectors re-synced to classLevel on
  //                    RE-APPLY (level-up). Must name the SUBSYSTEM's
  //                    real level inputs — psionics is .psi-manifester-
  //                    level, maneuvers .tom-init-level, etc. (The old
  //                    hard-coded '.sc-caster-level, .pp-manifester-level'
  //                    matched NONE of these, so a re-applied psionic
  //                    class never bumped its manifester level — fixed by
  //                    passing the correct selectors from ensureCasterTab.)
  function ensureSimpleCasterTab(type, className, classLevel, opts) {
    opts = opts || {};
    const levelSelectors = opts.levelSelectors
      || ['.sc-caster-level', '.psi-manifester-level'];
    const existing = findExistingCasterPanel(type, className);
    if (existing) {
      for (const sel of levelSelectors) {
        const cl = existing.querySelector(sel);
        if (cl) {
          cl.value = classLevel;
          cl.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      return existing;
    }
    const data = Object.assign(
      { name: className, notes: className }, opts.createData || {});
    Spells.addCaster(type, data);
    return findExistingCasterPanel(type, className);
  }

  // ============================================================
  // Class skills integration
  // ============================================================

  // Knowledge subtype spellings differ between the sheet's fixed list
  // (data.js uses abbreviated labels) and the DB's free-text
  // `class_skills` strings (lowercased, and sometimes spelled out).
  // Map normalized DB subtype → the sheet's subtypeLabel, both compared
  // lowercased. Anything not listed falls through to a direct
  // case-insensitive subtype match (which already covers arcana,
  // religion, the planes, nature, dungeoneering, geography, history,
  // local, nobility, …).
  const KNOWLEDGE_SUBTYPE_ALIASES = {
    'architecture and engineering': 'arch. & eng.',
    'architecture': 'arch. & eng.',
    'arch. and eng.': 'arch. & eng.',
    'nobility and royalty': 'nobility',
    'royalty and nobility': 'nobility',
  };

  // A Knowledge spec that names no single concrete subtype — "all",
  // "all skills, taken individually", "any", "any one/two/three", or a
  // bare "Knowledge" — expands to EVERY Knowledge row. The "any N"
  // choose-some forms are intentionally expanded to all (the user can
  // untick the ones they didn't pick); marking nothing was the bug.
  function isKnowledgeAllSpec(inner) {
    const s = inner.trim().toLowerCase();
    return s === '' || /^all\b/.test(s) || /^any\b/.test(s)
      || /individually/.test(s);
  }

  // Resolve a class-skill spec to the matching `.skill-class-check`
  // checkboxes in the Skills tab. Specs:
  //   "Climb"                → exact-match by .skill-name
  //   "Knowledge (religion)" → case-insensitive match against a Knowledge
  //                            subtype row (DB strings are lowercased)
  //   "Knowledge (all skills, taken individually)" / "(any)" / bare
  //                          → all Knowledge subtype rows
  //   "Craft" / "Perform" / "Profession" → all currently-added subtype
  //                            entries for that base skill
  function findSkillCheckboxesForSpec(spec) {
    const out = [];
    const tab = document.getElementById('tab-skills');
    if (!tab) return out;

    const specTrim = String(spec || '').trim();

    // Knowledge — heterogeneous, lowercased DB strings need tolerant
    // matching. Catches "Knowledge", "Knowledge (arcana)", and the whole
    // all/any/individually family.
    const km = specTrim.match(/^knowledge\s*(?:\((.*)\))?\s*$/i);
    if (km) {
      const inner = km[1] || '';
      const all = isKnowledgeAllSpec(inner);
      let want = inner.trim().toLowerCase();
      if (KNOWLEDGE_SUBTYPE_ALIASES[want]) want = KNOWLEDGE_SUBTYPE_ALIASES[want];
      // FR campaign "Knowledge (<region> local)" → the generic Local row.
      if (/\blocal$/.test(want)) want = 'local';
      tab.querySelectorAll('tr[data-skill-index]').forEach(tr => {
        const name = tr.querySelector('.skill-name')?.textContent?.trim() || '';
        const m = name.match(/^Knowledge\s*\((.*)\)\s*$/i);
        if (!m) return;
        if (all || m[1].trim().toLowerCase() === want) {
          const cb = tr.querySelector('.skill-class-check');
          if (cb) out.push(cb);
        }
      });
      return out;
    }
    if (spec === 'Craft' || spec === 'Perform' || spec === 'Profession') {
      tab.querySelectorAll(`tr[data-subtype-of="${spec}"]`).forEach(tr => {
        const cb = tr.querySelector('.skill-class-check');
        if (cb) out.push(cb);
      });
      return out;
    }
    // Specific Craft/Perform/Profession subtype, e.g. "Craft (alchemy)".
    // Match an existing subtype row case-insensitively (rows may be
    // user-made or auto-created by a structured bonus, e.g. Gnome alchemy).
    const subM = specTrim.match(/^(Craft|Perform|Profession)\s*\((.+)\)\s*$/i);
    if (subM) {
      const base = subM[1].toLowerCase(), sub = subM[2].trim().toLowerCase();
      tab.querySelectorAll('tr[data-subtype-of]').forEach(tr => {
        if ((tr.dataset.subtypeOf || '').toLowerCase() !== base) return;
        const s = (tr.querySelector('.skill-subtype-input')?.value || '').trim().toLowerCase();
        if (s === sub) { const cb = tr.querySelector('.skill-class-check'); if (cb) out.push(cb); }
      });
      return out;
    }
    // Plain skill — exact match by display name.
    tab.querySelectorAll('tr[data-skill-index]').forEach(tr => {
      const name = tr.querySelector('.skill-name')?.textContent?.trim() || '';
      if (name === spec) {
        const cb = tr.querySelector('.skill-class-check');
        if (cb) out.push(cb);
      }
    });
    return out;
  }

  // Tick class-skill checkboxes for `className`. Tracks the originating
  // class on the checkbox via dataset.classSkillSources (comma-separated)
  // so removeClass can untick only when no other applied class still
  // claims it. Manually-ticked boxes (no dataset.classSkillSources) are
  // never modified by remove.
  // Set of every feat name (lowercased) in the DB. Used to recognize when
  // a class feature IS a granted feat (Track, Endurance, Scribe Scroll).
  // Cached after the first DB-ready build.
  let _featNameSet = null;
  function featNameSet() {
    if (_featNameSet) return _featNameSet;
    const s = new Set();
    if (window.DB && DB.isLoaded()) {
      for (const r of DB.query(
        "SELECT DISTINCT LOWER(name) AS n FROM entry WHERE type='feat'")) {
        if (r.n) s.add(r.n);
      }
      _featNameSet = s;   // only cache once the DB is actually loaded
    }
    return s;
  }

  // Inject the FIXED bonus feats a class grants into the Feats tab as
  // derived rows. The reliable signal (audited DB-wide 2026-06-29): a
  // class_features entry whose NAME matches a feat AND whose DESCRIPTION
  // says "bonus feat". This catches genuine grants (Track/Endurance/
  // Scribe Scroll/Weapon Finesse/…) while excluding same-named class
  // features that aren't feat grants (Damage Reduction, Trap Sense,
  // Scent) and choice-based "Bonus Feats" (which name no specific feat).
  // Rows are DERIVED (Feats.collectData skips data-from-class-feat), so
  // they re-derive on load rather than persisting + duplicating — same
  // model as bloodline.syncBonusFeats. Reconcile-idempotent.
  function syncClassBonusFeats() {
    const container = document.getElementById('feats-container');
    if (!container || typeof Feats === 'undefined'
        || typeof Feats.addFeat !== 'function') return;
    const feats = featNameSet();
    if (!feats.size) return;
    const strip = s => String(s || '').replace(/\s*\([^)]*\)\s*/g, ' ').trim();
    const wanted = [];
    const seen = new Set();
    // At the class level: a gestalt class on both sides grants by all its levels.
    for (const pc of featureClasses()) {
      if (!pc || !pc.classId) continue;
      const cf = fetchClassFeatures(pc.classId);
      if (!cf) continue;
      for (const f of cf) {
        if (Number(f.level_acquired || 0) > Number(pc.level || 0)) continue;
        const nm = strip(f.name).toLowerCase();
        if (!nm || !feats.has(nm)) continue;
        if (!/bonus feat/i.test(f.description || '')) continue;
        const key = `${pc.className}|${nm}|${f.level_acquired}`;
        if (seen.has(key)) continue;
        seen.add(key);
        wanted.push({ feat: strip(f.name), level: f.level_acquired,
                      cls: pc.className, key });
      }
    }
    const existing = [...container.querySelectorAll(
      '.feat-row[data-from-class-feat="1"]')];
    const existingKeys = existing.map(r => r.dataset.classFeatKey || '');
    const wantedKeys = wanted.map(w => w.key);
    const inSync = existingKeys.length === wantedKeys.length
      && existingKeys.every((k, i) => k === wantedKeys[i]);
    if (inSync) return;
    existing.forEach(r => r.remove());
    for (const w of wanted) {
      // sourceLabel: renders a read-only info box (like picker-added feats)
      // with the granting class shown as a tag, not an editable spec.
      // Marked and placed by addFeat (the end of the unsectioned block); use
      // the row it returns, not the list's last row.
      const row = Feats.addFeat(w.feat, {
        sourceLabel: `${w.cls} bonus feat — L${w.level}`, featLevel: w.level,
        mark: { 'data-from-class-feat': '1' }, rowClass: 'feat-from-class',
      });
      if (!row) continue;
      row.dataset.classFeatKey = w.key;
    }
  }

  // Auto-fill the Class Features tab from a class's class_features data.
  // For classes that have UI fields (turn-undead, rage), we map the
  // relevant features. Existing non-empty fields are left alone so user
  // overrides survive re-apply. Idempotent.
  function populateClassFeaturesTab(className, level, classId) {
    if (!classId) return;
    const features = fetchClassFeatures(classId);
    if (!features) return;
    const acquired = features.filter(f =>
      Number(f.level_acquired || 0) <= Number(level));
    if (!acquired.length) return;

    // Set the field if it's currently empty AND tag it with
    // `data-from-class=<className>` so removeClass can later strip
    // values it auto-filled. Manual user edits (input events) clear
    // the marker so the user's override survives a class removal.
    // The clear-on-edit listener is attached only once per element
    // (guarded by `data-from-class-wired`).
    const setIfEmpty = (id, val) => {
      const el = document.getElementById(id);
      if (!el || el.value.trim()) return;
      el.value = val;
      el.dataset.fromClass = className;
      if (!el.dataset.fromClassWired) {
        el.dataset.fromClassWired = '1';
        el.addEventListener('input', (ev) => {
          // Only clear the marker if THIS event isn't the synthetic
          // one we dispatched right after setting the value. The
          // distinguisher: when we set, isTrusted is false and we
          // dispatch immediately. User keystrokes are trusted.
          if (ev.isTrusted) delete el.dataset.fromClass;
        });
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };

    // M3 (2026-05-16 play-feel pass): when the player has a non-zero
    // ability score set, substitute the actual mod into the template
    // so the displayed value is computed (e.g. "3 + CHA mod" → "5"
    // for CHA 16, "1d20 + CHA mod" → "1d20 + 3"). Falls back to the
    // raw template string when the ability isn't set yet — re-applying
    // the class after setting abilities picks up the new value.
    // Future enhancement: store the template in a data-attribute and
    // re-substitute on every recalcAll so changing an ability mid-
    // game updates the displayed value automatically.
    function getMod(ab) {
      // getAbilityMod isn't on window — read the pre-computed mod from
      // the corresponding `<span id="{ab}-mod">` ("+1", "-2", "+0").
      // Returns null if no score is set (span empty / unparseable).
      const span = document.getElementById(`${ab.toLowerCase()}-mod`);
      if (!span) return null;
      const txt = (span.textContent || '').trim();
      if (!txt) return null;
      const m = parseInt(txt, 10);
      return Number.isFinite(m) ? m : null;
    }
    function fmtDieModifier(n) {
      if (!Number.isFinite(n) || n === 0) return '';
      return ` ${n >= 0 ? '+' : '-'} ${Math.abs(n)}`;
    }

    // ---- Turn / Rebuke Undead --------------------------------------------
    const hasTurn = acquired.some(f =>
      /\bturn\b|\brebuke\b/i.test(f.name || ''));
    if (hasTurn) {
      const chaMod = getMod('CHA');
      setIfEmpty(
        'turn-per-day',
        chaMod !== null ? String(3 + chaMod) : '3 + CHA mod'
      );
      setIfEmpty(
        'turn-check',
        chaMod !== null ? `1d20${fmtDieModifier(chaMod)}` : '1d20 + CHA mod'
      );
      setIfEmpty(
        'turn-damage',
        chaMod !== null
          ? `2d6${fmtDieModifier(level + chaMod)}`
          : `2d6 + ${level} + CHA mod`
      );
    }

    // ---- Rage / Greater Rage / Mighty Rage --------------------------------
    const rageFeat = acquired.find(f => /^rage$/i.test(f.name || ''));
    if (rageFeat) {
      // Rages/day progression for Barbarian (PHB p.25):
      //   L1=1, L4=2, L8=3, L12=4, L16=5, L20=6.
      // Use a closed-form: 1 + floor((L-1)/4), capped at level/4 milestones.
      const perDay = 1 +
        (level >= 4 ? 1 : 0) +
        (level >= 8 ? 1 : 0) +
        (level >= 12 ? 1 : 0) +
        (level >= 16 ? 1 : 0) +
        (level >= 20 ? 1 : 0);
      setIfEmpty('rage-per-day', String(perDay));
      // Greater (L11), Mighty (L20) bumps.
      const hasMighty = acquired.some(f => /mighty rage/i.test(f.name || ''));
      const hasGreater = acquired.some(f => /greater rage/i.test(f.name || ''));
      const strConBump = hasMighty ? 8 : hasGreater ? 6 : 4;
      const will = hasMighty ? '+4' : hasGreater ? '+3' : '+2';
      // Duration is "3 + the character's (NEWLY IMPROVED) Constitution
      // modifier" (PHB p.25) — the raging score, not the resting one. We
      // were filling 3 + the resting mod, which is 2-4 rounds short.
      //
      // getMod reads the displayed #con-mod, which already includes the
      // rage bump when the toggle happens to be on; subtract exactly what
      // the toggle added (class-features.js applies the #rage-str-con
      // value to CON) so the answer doesn't depend on the toggle state.
      const conMod = getMod('CON');
      let ragedConMod = null;
      if (conMod !== null) {
        const toggleOn = !!document.getElementById('rage-active')?.checked;
        const applied = toggleOn
          ? (parseInt(document.getElementById('rage-str-con')?.value, 10) || 0)
          : 0;
        const restingConMod = conMod - Math.floor(applied / 2);
        ragedConMod = restingConMod + Math.floor(strConBump / 2);
      }
      setIfEmpty(
        'rage-duration',
        ragedConMod !== null
          ? String(3 + ragedConMod)
          : `3 + raging CON mod (CON +${strConBump})`
      );
      setIfEmpty('rage-str-con', `+${strConBump}`);
      setIfEmpty('rage-will', will);
      setIfEmpty('rage-ac', '-2');
    }
  }

  // Shared "fill only if blank, tag with data-from-class, clear the
  // marker on user edit" setter for class-driven panel auto-fill.
  // Returns a setIfEmpty(selector, value) closure scoped to `panel` /
  // `className`. Centralizes the M2 contract — user edits survive
  // re-apply; removeClass strips untouched auto-fills via the
  // data-from-class marker — so the maneuver / invocation / binder
  // count populators below all behave identically.
  function makeClassFieldSetter(panel, className) {
    return (sel, val) => {
      const el = panel.querySelector(sel);
      if (!el) return;
      // Fill when blank, OR re-sync when the field still carries OUR
      // auto-fill marker (the player hasn't hand-edited it — a manual
      // edit clears data-fromClass via the isTrusted listener below).
      // This lets per-level counts (maneuvers/invocations known, max
      // vestige level) advance on level-up — e.g. Binder 5→9 bumps Max
      // Vestige Level 3→5 — while a value the player typed is preserved.
      // (Programmatic re-fills dispatch a non-trusted input event, so
      // they never trip the marker-clearing listener.)
      const wireClear = () => {
        if (el.dataset.fromClassWired) return;
        el.dataset.fromClassWired = '1';
        el.addEventListener('input', (ev) => {
          if (ev.isTrusted) delete el.dataset.fromClass;
        });
      };
      const stillAuto = el.dataset.fromClass === className;
      if (el.value.trim() && !stillAuto) {
        // Self-heal a marker lost across save/load. These fields live in
        // dynamic panels with class-based selectors (no id), so the
        // _fromClassMarkers persistence — which is id + data-from-class only —
        // skips them; a loaded character's counts then froze on level-up
        // (Warlock highest grade, etc.). If the current value already equals
        // what we'd write, it WAS our auto-fill, so re-stamp the marker and
        // resume tracking. A genuine manual override differs from the derived
        // value, so it's still left untouched.
        if (el.value.trim() === String(val)) {
          el.dataset.fromClass = className;
          wireClear();
        }
        return;
      }
      el.value = val;
      el.dataset.fromClass = className;
      wireClear();
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
  }

  // Resolve the class_table row for `classId` at `level` (or null).
  // Shared by the count populators below. Different subsystems store
  // their per-level counts differently — ToB / Warlock under a nested
  // `columns` block, Binder as a top-level `max_vestige_level` field —
  // so callers read the row directly rather than assuming a shape.
  function classTableRowAt(classId, level) {
    if (!classId) return null;
    const table = fetchClassTable(classId);
    if (!table || !table.length) return null;
    return table.find(r => Number(r.level) === Number(level)) || null;
  }

  // "3rd" / "1st" / "10th" / 3 → leading integer; null if unparseable.
  function parseOrdinalInt(v) {
    if (v == null) return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const m = String(v).match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
  }

  // M2: Populate Tome of Battle maneuver/stance counts on the panel
  // from the class_table row's `columns` block. setIfEmpty pattern:
  // only fills empty fields, tags with data-from-class, clears the
  // marker on user edit.
  function populateManeuverPanelCounts(panel, className, level) {
    if (!panel) return;
    // Find the class's classId via the picked-classes list (we know it
    // was just applied, so it's there). Union so a Side-B martial adept
    // resolves too.
    const entry = classPool().find(p => p.className === className);
    const row = classTableRowAt(entry?.classId, level);
    if (!row || !row.columns) return;
    const cols = row.columns;
    const setPanelIfEmpty = makeClassFieldSetter(panel, className);
    setPanelIfEmpty('.tom-init-level',     String(level));
    if (cols.maneuvers_known   != null) setPanelIfEmpty('.tom-known-count',   String(cols.maneuvers_known));
    if (cols.maneuvers_readied != null) setPanelIfEmpty('.tom-readied-count', String(cols.maneuvers_readied));
    if (cols.stances_known     != null) setPanelIfEmpty('.tom-stances-count', String(cols.stances_known));
  }

  // Warlock-style invocation counts. The class_table row's `columns`
  // block carries invocations_known per level (Warlock L5 → 3). Highest
  // Grade and the per-grade breakdown aren't in the table (grade access
  // is a level formula in the class text), so we prefill the known count
  // only; the player sets Highest Grade. Same setIfEmpty contract.
  // Psionic per-level counts. XPH / CPsi print Power Points/Day, Powers Known
  // and Maximum Power Level Known as class_table columns, and the manifesting
  // ability is fixed per class — but none of it was reaching the panel, so a
  // Wilder opened with an empty Base PP box and no ability selected and the
  // whole PP/DC chain computed from zero (report rms2arc8p-9pye).
  //
  // Base PP is the table column ONLY: the ability-score bonus PP is derived
  // separately by Spells.recalc into .psi-pp-bonus, so writing the combined
  // number here would double-count it.
  function populatePsionicPanelCounts(panel, className, level, classId) {
    if (!panel) return;
    const set = makeClassFieldSetter(panel, className);
    const c = cols(classTableRowAt(classId, level));
    if (c.power_points_day != null) set('.psi-pp-base', String(c.power_points_day));
    if (c.powers_known != null) set('.psi-powers-known', String(c.powers_known));
    // "1st"/"2nd"/… in the table; the panel field is a number input.
    const maxLvl = parseOrdinalInt(c.max_power_level);
    if (maxLvl != null) set('.psi-max-level', String(maxLvl));
    const ability = getKeyAbility(className);
    if (ability) set('.psi-ability', ability);
    // ...and make the panel AROUND the field agree with it. The field was
    // already correct; the tabs and DC rows were built at nine and stayed
    // there, so a Wilder 3 showed power levels 1st-9th (rmssl68sl-at73).
    // Hides rather than removes, so levelling up brings them back.
    if (typeof Spells !== 'undefined' && Spells.syncPsiMaxLevel) {
      try { Spells.syncPsiMaxLevel(panel); } catch (e) { /* never break apply */ }
    }
  }

  function populateInvocationPanelCounts(panel, className, level, classId) {
    if (!panel) return;
    const set = makeClassFieldSetter(panel, className);
    const known = classTableRowAt(classId, level)?.columns?.invocations_known;
    if (known != null) set('.invo-known-count', String(known));
    const grade = highestInvocationGradeAt(classId, level);
    if (grade) set('.invo-highest-grade', grade);
  }

  // Highest invocation grade unlocked at `level`. Neither invocation class
  // gives the grade its own class_table column — both print the unlock in
  // the `special` prose:
  //   Warlock (CArc)          L1 "…, invocation (least)"
  //                           L6 "New invocation (least or lesser)"
  //                          L11 "…, new invocation (least, lesser, or greater)"
  //   Dragonfire Adept (DrM)  L1 "…, least invocations"  L6 "…, lesser invocations"
  // So: scan every row up to `level` that mentions an invocation and keep
  // the highest grade word seen. Both books unlock at 1/6/11/16.
  const INVOCATION_GRADES_ASC = ['least', 'lesser', 'greater', 'dark'];

  function highestInvocationGradeAt(classId, level) {
    const table = fetchClassTable(classId);
    if (!table || !table.length) return null;
    let best = -1;
    for (const row of table) {
      if (Number(row.level) > Number(level)) continue;
      const special = String(row.special || '');
      if (!/invocation/i.test(special)) continue;
      for (let i = INVOCATION_GRADES_ASC.length - 1; i > best; i--) {
        if (new RegExp(`\\b${INVOCATION_GRADES_ASC[i]}\\b`, 'i').test(special)) {
          best = i;
          break;
        }
      }
    }
    if (best < 0) return null;
    const g = INVOCATION_GRADES_ASC[best];
    return g.charAt(0).toUpperCase() + g.slice(1);
  }

  // Binder vestige counts. Two row shapes: the legacy extraction carried
  // max_vestige_level as a top-level ordinal string ("3rd"); the ToM
  // re-walk bakes it into the special column ("Pact augmentation
  // (2 abilities); Maximum Vestige Level 3rd") — parse either into the
  // panel's Max Vestige Level field. The walk's row is verbatim, so when
  // a level row doesn't RE-STATE the maximum, scan downward for the most
  // recent row that does (the table only prints it when it changes).
  // Max Vestiges Bound isn't a table column (it's a level rule in the
  // class text), so it's left for the player. Same setIfEmpty contract.
  function populateBinderPanelCounts(panel, className, level, classId) {
    if (!panel) return;
    const rowMax = (row) => {
      if (!row) return null;
      const direct = parseOrdinalInt(row.max_vestige_level);
      if (direct != null) return direct;
      const m = String(row.special || '').match(/maximum vestige level\s+(\d+)/i);
      return m ? parseInt(m[1], 10) : null;
    };
    let mv = null;
    for (let l = Number(level); l >= 1 && mv == null; l--) {
      mv = rowMax(classTableRowAt(classId, l));
    }
    if (mv == null) return;
    makeClassFieldSetter(panel, className)('.bind-max-vestige', String(mv));
  }

  // Copy an incarnum meldshaper's per-level counts (soulmelds shaped /
  // essentia pool / chakra binds, all in the class_table row's `columns`
  // block) into the Equipment tab's soulmeld counter inputs. These
  // counters live on a different tab (no panel), so we target them by id
  // off `document`. The Equipment fields default to "0", so unlike the
  // spell-panel setter we treat "0" as unset too — the first apply fills
  // them, level-up re-syncs while still auto-marked, and removeClass
  // strips them via the global data-from-class sweep
  // (removeAutoFilledClassFeatureFields). A user-typed non-zero value
  // clears the marker (isTrusted listener) and is preserved.
  // `extra` (optional, the meldshaping pillar): {soulmelds, chakra_binds} a PrC
  // grants of its own (Necrocarnate), added to the row's printed values. Essentia
  // takes none. With no extra the row is written exactly as before.
  function populateIncarnumCounts(className, level, classId, extra) {
    const row = classTableRowAt(classId, level);
    const cols = row && row.columns;
    if (!cols) return;
    const set = (sel, val) => {
      const el = document.querySelector(sel);
      if (!el) return;
      const cur = (el.value || '').trim();
      const stillAuto = el.dataset.fromClass === className;
      if (cur !== '' && cur !== '0' && !stillAuto) return;
      el.value = String(val);
      el.dataset.fromClass = className;
      if (!el.dataset.fromClassWired) {
        el.dataset.fromClassWired = '1';
        el.addEventListener('input', (ev) => {
          if (ev.isTrusted) delete el.dataset.fromClass;
        });
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const addMelds = (extra && extra.soulmelds) || 0;
    const addBinds = (extra && extra.chakra_binds) || 0;
    if (cols.soulmelds    != null) set('#sm-max-soulmelds',
      addMelds ? Number(cols.soulmelds) + addMelds : cols.soulmelds);
    if (cols.essentia     != null) set('#sm-max-essentia',  cols.essentia);
    if (cols.chakra_binds != null) set('#sm-max-binds',
      addBinds ? Number(cols.chakra_binds) + addBinds : cols.chakra_binds);
    // The apply-time entry point. The counters are TOTALS now (refreshAllMeldshaping,
    // 2026-12-08), so the class's own row above is superseded straight away.
    refreshAllMeldshaping();
  }

  // Variant classes (variant_of) inherit their PARENT's class features —
  // but only the ones the variant actually GETS (its class_table special
  // column enumerates them), each surfaced at the VARIANT's own level. The
  // variant's own features win on a name conflict (e.g. Mystic Ranger's
  // weaker Spells, its "no animal companion" note). Reuses the ACF
  // inheritance matcher exposed on ClassVariants. Non-variant classes get
  // their own features back unchanged.
  function getEffectiveClassFeatures(classData) {
    const own = Array.isArray(classData && classData.class_features)
      ? classData.class_features : [];
    if (!classData || !classData.variant_of
        || typeof ClassVariants === 'undefined'
        || typeof ClassVariants.buildFeatureLevelMap !== 'function'
        || typeof ClassVariants.matchFeatureLevel !== 'function') {
      return own;
    }
    const parent = ClassVariants.getClassData(classData.variant_of);
    if (!parent || !Array.isArray(parent.class_features)) return own;
    const fmap = ClassVariants.buildFeatureLevelMap(classData);
    const ownNames = new Set(
      own.map(f => String(f.name || '').toLowerCase().trim()));
    const merged = [...own];
    for (const pf of parent.class_features) {
      const nm = String(pf.name || '').toLowerCase().trim();
      if (!nm || ownNames.has(nm)) continue;   // variant's own wins
      // Inherit only if the variant actually gets this feature (its
      // class_table enumerates it); surface it at the variant's own level.
      const lvl = ClassVariants.matchFeatureLevel(pf.name, fmap);
      if (lvl == null) continue;               // variant doesn't get it
      merged.push({ ...pf, level_acquired: lvl,
        _inheritedFrom: classData.variant_of });
    }
    merged.sort((a, b) =>
      Number(a.level_acquired || 0) - Number(b.level_acquired || 0));
    return merged;
  }

  // Cache parsed (+ inheritance-merged) class_features per class entry id,
  // same pattern as fetchClassTable.
  const classFeaturesCache = new Map();
  function fetchClassFeatures(classId) {
    if (classFeaturesCache.has(classId)) {
      return classFeaturesCache.get(classId);
    }
    const row = DB.queryOne(
      "SELECT data AS data_json FROM entry WHERE id = ?", [classId]);
    let classData = {};
    if (row && row.data_json) {
      try { classData = JSON.parse(row.data_json) || {}; }
      catch (e) { console.warn('[class-picker] bad class data JSON', e); }
    }
    const arr = getEffectiveClassFeatures(classData);
    // Don't cache a variant's features computed before ClassVariants is
    // available (it would lock in the un-inherited fallback). In practice
    // fetchClassFeatures only runs on user interaction / DB.ready, well
    // after all modules load — this guard is belt-and-suspenders.
    const incompleteVariant = classData.variant_of &&
      (typeof ClassVariants === 'undefined'
       || typeof ClassVariants.buildFeatureLevelMap !== 'function');
    if (!incompleteVariant) classFeaturesCache.set(classId, arr);
    return arr;
  }

  // The class-skill list a class actually grants, with any applied
  // alternate-class-feature delta layered on (report rmsrsfz51-2grp's family:
  // 11 UA variants change the list). Removals run before adds, so a variant
  // that swaps one skill for another — "Replace Diplomacy with Bluff" — lands
  // as both, in either authoring order.
  //
  // "Knowledge (all)" needs no special handling: findSkillCheckboxesForSpec
  // already resolves the whole all/any/individually family to every Knowledge
  // row, so the token passes straight through as an ordinary spec and the
  // Cloistered Cleric picks up a new subtype the day one is added.
  function classSkillsWithVariants(className, skills) {
    let out = Array.isArray(skills) ? skills.slice() : [];
    // A custom class has no variants (matchesClass would pair it with a class it
    // shares a token with).
    if (customDefinition(className)) return out;
    try {
      if (typeof ClassFeatures === 'undefined' ||
          typeof ClassFeatures.getCustomizations !== 'function') return out;
      const matches = (typeof ClassVariants !== 'undefined' &&
                       typeof ClassVariants.matchesClass === 'function')
        ? ClassVariants.matchesClass
        : (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
      const norm = (s) => String(s || '').trim().toLowerCase();
      for (const c of ClassFeatures.getCustomizations()) {
        const chg = c.classSkillChanges;
        if (!chg || !matches(className, c.class)) continue;
        for (const rem of (chg.remove || [])) {
          const k = norm(rem);
          out = out.filter(s => norm(s) !== k);
        }
        for (const add of (chg.add || [])) {
          if (!out.some(s => norm(s) === norm(add))) out.push(add);
        }
      }
    } catch (e) { /* a variant must never break class-skill application */ }
    return out;
  }

  function applyClassSkills(className) {
    const skills = classSkillsWithVariants(className, getClassSkills(className));
    if (!skills || !skills.length) return;
    for (const spec of skills) {
      for (const cb of findSkillCheckboxesForSpec(spec)) {
        const sources = (cb.dataset.classSkillSources || '')
          .split(',').filter(Boolean);
        if (!sources.includes(className)) sources.push(className);
        cb.dataset.classSkillSources = sources.join(',');
        if (!cb.checked) {
          cb.checked = true;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }
  }

  function removeClassSkills(className) {
    const tab = document.getElementById('tab-skills');
    if (!tab) return;
    tab.querySelectorAll('.skill-class-check[data-class-skill-sources]')
      .forEach(cb => {
        const sources = (cb.dataset.classSkillSources || '')
          .split(',').filter(Boolean);
        const idx = sources.indexOf(className);
        if (idx < 0) return;
        sources.splice(idx, 1);
        if (sources.length === 0) {
          delete cb.dataset.classSkillSources;
          // No class claims it, so no prior class either; reconcileCurrentClassSkills
          // only visits sourced boxes, and the ◆ stayed after its class was removed.
          delete cb.dataset.priorClassSkill;
          setPriorClassSkillMark(cb, null);
          // A pinned skill stays a class skill even when no class claims it any
          // more (report rmsny857o) — keep it checked; just drop the sourcing.
          if (cb.checked && cb.dataset.pinned !== '1') {
            cb.checked = false;
            cb.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } else {
          cb.dataset.classSkillSources = sources.join(',');
        }
      });
  }

  // ============================================================
  // Current-class-skill reconciliation (2026-06-16, Ryan's call)
  // ============================================================
  //
  // applyClassSkills/removeClassSkills (above) maintain
  // dataset.classSkillSources = the UNION of every applied class that claims
  // each skill. That's the right input for "is this a class skill for ANY
  // class" (= max-rank eligibility), but it doesn't distinguish the CURRENT
  // class (skills you can buy at 1 pt/rank now) from a PRIOR class (skills
  // that still count toward your max ranks but cost 2 pt/rank now).
  //
  // Ryan's model: the checkbox reflects the CURRENT (last-in-timeline) class
  // only; skills that are class skills SOLELY via an earlier class get a
  // separate "prior" marker. Everything here is DERIVED from classSkillSources
  // (rebuilt on load) + the build timeline's last class — no new persisted
  // field. Legacy saves whose `classSkill` booleans hold the old union migrate
  // forward automatically: on load applyClassSkills re-sources the rows, then
  // reconcile re-points the checkbox to the current class and stamps the marks.

  // The "current" class = the last class in the build timeline (Ryan: "use the
  // class skills for the last class in the timeline").
  //
  // Subtlety: the timeline is AUTO-RECONSTRUCTED from the picker (in picker
  // order) on every `classes-changed`, so an auto timeline ALWAYS ends in the
  // last PICKED class. But that reconstruction fires AFTER a fresh apply's
  // reconcile, so reading the auto timeline mid-apply yields the PREVIOUS
  // class (a one-cycle lag). Therefore: trust the timeline only when the user
  // has actually CURATED it (a row without `_reconstructed`) — that's the case
  // where it can legitimately diverge from picker order; otherwise use the
  // always-fresh last picked class (identical to a fresh auto timeline, no lag).
  //
  // CharacterHistory is a top-level `const` global (accessible by name, NOT as
  // window.CharacterHistory). Mirror how build-timeline.js references it.
  function getCurrentClassName() {
    let timelineLast = null, userCurated = false;
    try {
      const hist = (typeof CharacterHistory !== 'undefined' && CharacterHistory.get)
        ? CharacterHistory.get() : [];
      if (Array.isArray(hist) && hist.length) {
        let last = hist[0];
        for (const e of hist) if ((e.level || 0) >= (last.level || 0)) last = e;
        timelineLast = (last && last.class_taken) ? last.class_taken : null;
        // BuildTimeline edits DELETE `_reconstructed` (rather than set false),
        // so any row missing it means the user touched the timeline.
        userCurated = hist.some(e => e && !e._reconstructed);
      }
    } catch (e) { /* fall through to picker order */ }
    if (userCurated && timelineLast) return timelineLast;
    // A dormant class is nobody's current class.
    const counted = countedEntries(pickedClasses);
    if (counted.length) return counted[counted.length - 1].className;
    return timelineLast;
  }

  // The set of classes that count as CURRENT for class-skill purposes.
  //
  // Non-gestalt: exactly one — whatever getCurrentClassName resolves to.
  //
  // Gestalt (UA p.72-73): the two tracks are PARALLEL, not sequential — a
  // Fighter//Wizard is BOTH classes at every level — so the current class on
  // EACH side is current. Reconciling against a single name marked the other
  // side's skills as "prior class skills" (2 pt/rank), which is wrong on both
  // counts: they're current, and they were never a previous class at all
  // (report rms23v9s6-1e1).
  function getCurrentClassNames() {
    const out = new Set();
    const single = getCurrentClassName();
    if (single) out.add(single);
    if (gestalt) {
      // Take the last picked class on BOTH sides. getCurrentClassName only
      // ever looks at Side A (or a curated timeline, which records one class
      // per level and so can only name one side).
      for (const side of [countedEntries(pickedClasses), countedEntries(pickedClassesB)]) {
        if (side.length) out.add(side[side.length - 1].className);
      }
    }
    return out;
  }

  // Total levels in one named class, across BOTH gestalt sides. A character
  // can hold the same class on each track, and for anything that reads "your
  // monk level" the answer is the levels they have, not the levels on side A.
  function getClassLevel(name) {
    const want = String(name || '').toLowerCase();
    if (!want) return 0;
    let lvl = 0;
    // Its readers want features, so a dormant class counts only once recalled.
    for (const side of [featureEntries(pickedClasses), featureEntries(pickedClassesB)]) {
      for (const e of side) {
        // Its readers want a DB class's features (monk damage, totem chakra); a
        // custom class of the name has none.
        if (e.custom) continue;
        if (String(e.className || '').toLowerCase() === want) lvl += (e.level || 0);
      }
    }
    return lvl;
  }

  // A monk's unarmed strike damage, from the DB rather than a copied table.
  //
  // The Monk entry already carries BOTH tables the rule needs: the Medium
  // progression as a per-level `columns.unarmed_damage` on the class table,
  // and Table 3-11 ("Small or Large Monk Unarmed Damage") in the entry's
  // `tables`. So this is a lookup by level and size, not a hand-transcribed
  // ladder that would rot the moment either was corrected upstream.
  //
  // The book gives Small, Medium and Large and nothing else, so any other size
  // returns no die WITH the reason. Extrapolating a Tiny monk's fists up an
  // unrelated progression would be inventing a rule.
  let _monkTables = null;
  function monkTables() {
    if (_monkTables) return _monkTables;
    if (typeof DB === 'undefined' || !DB.isLoaded || !DB.isLoaded()) return null;
    try {
      const row = DB.queryOne(
        "SELECT data FROM entry WHERE type='class' AND name='Monk' LIMIT 1");
      if (!row) return null;
      const d = JSON.parse(row.data);
      const byLevel = {};
      for (const r of (d.class_table || [])) {
        const dmg = (r.columns || {}).unarmed_damage;
        if (r.level && dmg) byLevel[r.level] = dmg;
      }
      let smallLarge = null;
      for (const t of (d.tables || [])) {
        if (/Small or Large Monk Unarmed Damage/i.test(t.caption || '')) {
          smallLarge = t.rows || [];
        }
      }
      _monkTables = { byLevel, smallLarge };
      return _monkTables;
    } catch (e) { return null; }
  }

  // "1st-3rd" / "20th" -> does it contain this level?
  function bandHasLevel(label, lvl) {
    const nums = String(label || '').match(/\d+/g);
    if (!nums || !nums.length) return false;
    const lo = parseInt(nums[0], 10);
    const hi = nums.length > 1 ? parseInt(nums[1], 10) : lo;
    return lvl >= lo && lvl <= hi;
  }

  function getMonkUnarmedDamage() {
    const lvl = getClassLevel('Monk');
    if (!lvl) return null;
    const t = monkTables();
    if (!t) return null;
    const size = (document.getElementById('char-size') || {}).value || 'Medium';
    const s = String(size).toLowerCase();
    if (s === 'medium') {
      const dice = t.byLevel[Math.min(lvl, 20)];
      return dice ? { dice, level: lvl, size: 'Medium' } : null;
    }
    const col = s === 'small' ? 1 : (s === 'large' ? 2 : null);
    if (col == null) {
      return { dice: null, level: lvl, size,
               note: 'the monk unarmed-damage tables cover Small, Medium and '
                     + 'Large only' };
    }
    for (const row of (t.smallLarge || [])) {
      if (bandHasLevel(row[0], Math.min(lvl, 20))) {
        return { dice: row[col], level: lvl, size: s === 'small' ? 'Small' : 'Large' };
      }
    }
    return null;
  }

  // Render (or clear) the small "prior class skill" marker beside a
  // class-skill checkbox. `priorSources` = the earlier classes that make this
  // a class skill, or null/[] to remove the marker.
  function setPriorClassSkillMark(cb, priorSources) {
    const cell = cb.closest('td') || cb.parentElement;
    if (!cell) return;
    let mark = cell.querySelector('.prior-class-skill-mark');
    if (priorSources && priorSources.length) {
      if (!mark) {
        mark = document.createElement('span');
        mark.className = 'prior-class-skill-mark';
        mark.textContent = '◆'; // ◆
        cb.insertAdjacentElement('afterend', mark);
      }
      mark.title = 'Class skill via a previous class (' + priorSources.join(', ')
        + ') — counts toward your maximum skill ranks, but costs 2 points per '
        + 'rank to buy at your current class.';
    } else if (mark) {
      mark.remove();
    }
  }

  // Reconcile every auto-managed class-skill checkbox against the CURRENT
  // class: tick it only when the current class claims the skill, and stamp a
  // prior-class marker when an EARLIER class (but not the current one) does.
  // Manual ticks (checkboxes with no classSkillSources) are left untouched.
  function reconcileCurrentClassSkills() {
    const tab = document.getElementById('tab-skills');
    if (!tab) return;
    const current = getCurrentClassNames();
    tab.querySelectorAll('.skill-class-check[data-class-skill-sources]')
      .forEach(cb => {
        // Pinned skills are always current class skills — never re-pointed to
        // "prior" or unticked by reconciliation (report rmsny857o).
        if (cb.dataset.pinned === '1') {
          if (!cb.checked) cb.checked = true;
          delete cb.dataset.priorClassSkill;
          setPriorClassSkillMark(cb, null);
          return;
        }
        const sources = (cb.dataset.classSkillSources || '')
          .split(',').filter(Boolean);
        if (!sources.length) return;
        // No resolvable current class → degrade to union (any source ticks).
        const isCurrent = current.size ? sources.some(s => current.has(s)) : true;
        const priorOnly = current.size
          ? sources.filter(s => !current.has(s)) : [];
        if (cb.checked !== isCurrent) cb.checked = isCurrent;
        const showPrior = !isCurrent && priorOnly.length > 0;
        if (showPrior) cb.dataset.priorClassSkill = priorOnly.join(',');
        else delete cb.dataset.priorClassSkill;
        setPriorClassSkillMark(cb, showPrior ? priorOnly : null);
      });
  }

  // Auto-populate Special Abilities from cumulative class features.
  // Tags entries with data-from-class="<className>" so subsequent applies
  // of the same class clean up only that class's entries (preserving
  // race traits and other classes' features).
  function populateSpecialAbilities(className, cumulative) {
    const container = document.getElementById('special-abilities-container');
    if (!container || typeof Feats?.addSpecialAbility !== 'function') return;

    // 1. This class's rows already on the list, in screen order. Matched on
    //    the data-from-class marker AND — as a backstop for characters saved
    //    before that marker round-tripped (feats.js persistence fix) — on the
    //    "[<ClassName> <lvl>] " text prefix this function stamps. Without the
    //    backstop, a legacy save's untagged class features wouldn't be found,
    //    so re-apply/level-up would re-add the cumulative set on top of them
    //    (the duplication bug).
    //
    //    They are UPDATED WHERE THEY STAND, not deleted and re-appended (report
    //    rmwvb64xt-b2gd: the player can reorder these rows, and a level-up used
    //    to put every one of them back at the bottom). A row is the same
    //    feature when its name, numbers set aside, agrees: "[Rogue 3] Sneak
    //    attack +2d6" becomes "[Rogue 5] Sneak attack +3d6" in place. Not the
    //    level too: a scaling feature's label is dated by its current step, so
    //    the level moves with the number. Same-named rows pair off in order. A
    //    new feature goes after the row of the feature before it; a row the
    //    class no longer grants, or a duplicate (the old bug), is removed.
    const tag = String(className);
    const prefix = `[${className} `;
    const oldRows = [];
    container.querySelectorAll('.special-ability-entry').forEach(ta => {
      const tagged = ta.dataset.fromClass === tag;
      const prefixed = (ta.value || '').startsWith(prefix);
      const row = ta.closest('.feat-row');
      if ((tagged || prefixed) && row) oldRows.push(row);
    });
    const featureKey = (label) => String(label).toLowerCase()
      .replace(/[+\-−×]?\s*\d+(?:d\d+)?/g, '#').replace(/\s+/g, ' ').trim();
    const oldByKey = new Map();          // name key -> rows, in screen order
    for (const row of oldRows) {
      const v = row.querySelector('.special-ability-entry').value || '';
      const m = v.match(/^\[.+? \d+\]\s*([^\n]*)/);
      if (!m) continue;
      const k = featureKey(m[1]);
      if (!oldByKey.has(k)) oldByKey.set(k, []);
      oldByKey.get(k).push(row);
    }
    const keptRows = new Set();
    let placedAfter = null;            // the row of the previous feature
    const insertionPoint = () => (placedAfter ? placedAfter.nextSibling
      : (oldRows.find(r => r.isConnected && !keptRows.has(r)) || null));

    // 2. Add new cumulative entries.
    //
    // ⚠ The BLAST line is re-read at the effective invocation level.
    //
    // `cumulative` is built from the class's own table at its RAW level, which
    // is right for every feature EXCEPT the one a prestige class advances.
    // Aku (Warlock 12 / Hellfire Warlock 3) blasts for 7d6 — the attack row
    // says so, because it uses effectiveInvocationLevel — while this list
    // regenerated "eldritch blast 6d6" off Warlock 12's own row. His SAVE held
    // the correct 7d6, so the two only diverged when a class was next applied:
    // a level-up silently downgraded the number in front of him.
    //
    // Narrow on purpose. Rebuilding the whole list at the effective level
    // would ALSO grant Warlock 13-15's other features (fiendish resilience 3,
    // DR 4/cold iron), and Hellfire Warlock advances invocations, blast damage
    // and caster level — not the rest of the class. So only the dice move.
    //
    // `firstLevel` deliberately stays 11: it marks when the feature was FIRST
    // gained, not what it currently deals. "[Warlock 11] eldritch blast 7d6"
    // is the correct reading of both halves.
    const blastNow = INVOCATION_USING_CLASSES.has(className)
      ? eldritchBlastDamage() : null;
    for (const c of cumulative) {
      let label = c.label;
      if (blastNow) {
        // Absolute notation only — a "+Nd6" row is a separate class's delta
        // and is not this class's total.
        label = label.replace(ELDRITCH_BLAST_RE, (m, sign) =>
          (sign === '+' ? m : m.replace(/\d+d\d+/, blastNow.damage)));
      }
      const text = `[${className} ${c.firstLevel}] ${label}`;
      const same = (oldByKey.get(featureKey(label)) || []).find(r => !keptRows.has(r));
      if (same) {
        const ta = same.querySelector('.special-ability-entry');
        ta.setAttribute('data-from-class', tag);
        // Rewrites the text (its rules were for the old text) and the locked
        // name box the marker gives the row (feats.js, report rmx3ypa7x-j3zs).
        Feats.setSpecialAbilityText(same, text);
        keptRows.add(same);
        placedAfter = same;
        continue;
      }
      const at = insertionPoint();
      // The row addSpecialAbility returns: once the list has sections, a new
      // row is not the last one (feats.js#placeRow).
      const fresh = Feats.addSpecialAbility(text, tag);
      if (fresh && at && at !== fresh && at.parentNode === container) {
        container.insertBefore(fresh, at);
      }
      if (fresh) placedAfter = fresh;
    }
    for (const row of oldRows) if (!keptRows.has(row)) row.remove();
  }

  // Minimal CSS.escape polyfill — quotes selector parts that contain
  // characters with special meaning (e.g. spaces in "Black Flame Zealot").
  function cssEscape(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(s);
    }
    return String(s).replace(/[^a-zA-Z0-9_-]/g, ch =>
      '\\' + ch.charCodeAt(0).toString(16) + ' ');
  }

  function setNumeric(id, value) {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function flashPanel(panel, msg, color) {
    if (!panel) return;
    const note = document.createElement('div');
    note.style.cssText = `margin-top:0.3rem;color:${color};font-style:italic`;
    note.textContent = msg;
    panel.appendChild(note);
    panel.style.display = 'block';
    setTimeout(() => note.remove(), 4000);
  }

  function parseJsonArray(s) {
    if (!s) return null;
    try { return JSON.parse(s); } catch { return null; }
  }

  // Render an array like [4,3,2,1,null,...] as "0:4 / 1:3 / 2:2 / 3:1"
  function formatSpellArray(arr) {
    return arr
      .map((n, i) => (n === null || n === undefined) ? null : `${i}:${n}`)
      .filter(Boolean)
      .join(' / ');
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Install persistence hooks IMMEDIATELY at module load (not after
  // DB.ready). character.js loads before class-picker.js per the
  // index.html script order, so `Character` is defined here. Without
  // this early install, a user loading a saved character before
  // DB.ready resolves would hit the ORIGINAL Character.loadData
  // (which ignores `_multiclass` entirely) — pickedClasses stays
  // empty, the chip list never renders, and a subsequent save
  // permanently wipes the saved multiclass array.
  installPersistenceHooks();

  DB.ready.then((db) => {
    if (db) {
      init();
      // If a character was loaded BEFORE DB.ready resolved (race on
      // page open + immediate dropdown click), any classes in the
      // save's `_multiclass` array are currently sitting in
      // pickedClasses as _unhydrated stubs. Fill in prog now that
      // the DB is available so the chip list still works and a
      // subsequent recalc has correct progressions.
      rehydrateUnhydratedClasses();
    }
  });

  // Class-feature fast movement (effects-aggregator P4). Curated map of the
  // classes whose feature grants a land-speed bonus: class name → (level) =>
  // {amount, bonus_category, requires_light?} | null. Barbarian's is untyped
  // and always on; Monk's is untyped but only unarmored + ≤ light load
  // (requires_light — the gate lives in character.js, which knows the load /
  // armor state). Extend as more speed-granting classes / PrCs are wired.
  const CLASS_FAST_MOVEMENT = {
    // Barbarian (SRD): +10 land in no/light/medium armor, not a heavy load.
    "Barbarian": (lvl) => lvl >= 1
      ? { amount: 10, bonus_category: "untyped", max_armor: "medium", max_load: "medium" } : null,
    // Monk unarmored speed bonus (PHB/SRD Table 3-10): +10 @5th, +20 @9th,
    // +30 @13th, +40 @17th. No armor, ≤ light load.
    "Monk": (lvl) => {
      const amt = lvl >= 17 ? 40 : lvl >= 13 ? 30 : lvl >= 9 ? 20 : lvl >= 5 ? 10 : 0;
      return amt ? { amount: amt, bonus_category: "untyped", max_armor: "none", max_load: "light" } : null;
    },
    // Scout (Complete Adventurer): Fast Movement +10 @3rd, +20 @11th, in
    // light/no armor and ≤ light load.
    "Scout": (lvl) => {
      const amt = lvl >= 11 ? 20 : lvl >= 3 ? 10 : 0;
      return amt ? { amount: amt, bonus_category: "untyped", max_armor: "light", max_load: "light" } : null;
    },
  };
  function getActiveSpeedBonuses() {
    // One row per class at its class level (featureClasses): a gestalt class on
    // both sides moves by all its levels; a class on either side still grants it.
    const byName = {};
    for (const c of featureClasses()) {
      if (!c || !c.className) continue;
      const lvl = parseInt(c.level, 10) || 0;
      byName[c.className] = Math.max(byName[c.className] || 0, lvl);
    }
    const out = [];
    for (const [name, fn] of Object.entries(CLASS_FAST_MOVEMENT)) {
      const lvl = byName[name];
      if (!lvl) continue;
      const b = fn(lvl);
      if (b) out.push(Object.assign({ bonus_type: "speed", mode: "land", source: name }, b));
    }
    return out;
  }

  // Class-feature SCALING bonuses (effects-aggregator, 2026-07-01) — features
  // whose amount grows with class level (Trap Sense, favored-enemy, ...). A
  // static DB stamp can't express these, so they live here as level → bonus
  // rows (like CLASS_FAST_MOVEMENT). Each fn returns null when not yet gained.
  // condition:null feeds the direct total; a condition → a situational note.
  const _sk = (target, amount, cat, cond) => ({ bonus_type: "skill", target,
    amount, bonus_category: cat || "untyped", condition: cond || null });
  const _sv = (target, amount, cat, cond) => ({ bonus_type: "save", target,
    amount, bonus_category: cat || "untyped", condition: cond || null });
  const _ac = (amount, cat, cond) => ({ bonus_type: "ac", target: null,
    amount, bonus_category: cat || "untyped", condition: cond || null });
  const _init = (amount, cat, cond) => ({ bonus_type: "initiative", target: null,
    amount, bonus_category: cat || "untyped", condition: cond || null });
  // Ability-LINKED save row (amount is the given ability's mod, resolved live by
  // DND35.resolveAbilityLinkedBonus). Divine Grace = Cha to all saves.
  const _svAbil = (target, ability, cond) => ({ bonus_type: "save", target,
    amount: null, bonus_category: "untyped", condition: cond || null,
    scaling: { kind: "ability", ability } });
  const _fivesk = (a, cond) => ["Bluff", "Listen", "Sense Motive", "Spot", "Survival"]
    .map(s => _sk(s, a, "untyped", cond));
  const CLASS_FEATURE_SCALING = {
    "Assassin": [{ feature: "Save Bonus Against Poison",
      fn: l => l >= 2 ? [_sv("all", Math.floor(l / 2), "untyped", "against poison")] : null }],
    // Divine Grace: Cha bonus on ALL saves (>=2nd). The Serenity feat (Dragon
    // Compendium) swaps Cha → Wis for divine grace; recognized here.
    "Paladin": [{ feature: "Divine Grace", fn: l => l >= 2 ? [_svAbil("all",
      (typeof Feats !== "undefined" && Feats.hasFeat && Feats.hasFeat("Serenity")) ? "wis" : "cha")] : null }],
    // Mental Bastion: +2 (>=4th), +4 (>=14th) vs sleep/stunning/paralysis/
    // poison/disease. Conditional → surfaces as a situational save note.
    "Dread Necromancer": [{ feature: "Mental Bastion", fn: l => l >= 4
      ? [_sv("all", l >= 14 ? 4 : 2, "untyped",
          "vs sleep, stunning, paralysis, poison, and disease")]
      : null }],
    "Barbarian": [{ feature: "Trap Sense", fn: l => { if (l < 3) return null;
      const a = Math.floor(l / 3); return [_sv("Reflex", a, "untyped", "vs traps"), _ac(a, "dodge", "vs traps")]; } }],
    "Cavalier": [{ feature: "Ride Bonus +2",
      fn: l => [_sk("Ride", l >= 9 ? 8 : l >= 7 ? 6 : l >= 4 ? 4 : 2, "competence", null)] }],
    "Darkwood Stalker": [{ feature: "Ancient Foe +2",
      fn: l => _fivesk(l >= 10 ? 8 : l >= 7 ? 6 : l >= 4 ? 4 : 2, "against orcs") }],
    "Drunken Master": [{ feature: "AC Bonus +1",
      fn: l => l >= 4 ? [_ac(l >= 9 ? 2 : 1, "untyped", null)] : null }],
    "Duelist": [{ feature: "Elaborate Parry (Ex)",
      fn: l => l >= 7 ? [_ac(l, "dodge", "when fighting defensively or using total defense in melee")] : null }],
    // CAdv batch (2026-07-05): the walk's scaling-marked rows are skipped by
    // the marker guard, so the self-applying ones live here. Curves read from
    // each FULL description. Deliberately NOT here: Nightsong Enforcer Skill
    // Teamwork (allies-only — never on the character's own sheet), Exemplar
    // Sustaining Presence / Intellectual Agility + the Ninja Wis-to-AC half
    // (ability-linked, Phase 3b's ability cascade), Streetfighter Always
    // Ready + the Scout Battle Fortitude initiative half (no initiative
    // consumer yet).
    "Dungeon Delver": [
      { feature: "Deep Survival",
        fn: l => [_sk("Survival", l, "untyped", "in underground environments")] },
      { feature: "Trap Sense", fn: l => { const a = l >= 10 ? 4 : l >= 7 ? 3 : l >= 4 ? 2 : 1;
        return [_sv("Reflex", a, "untyped", "vs traps"), _ac(a, "dodge", "vs traps")]; } }],
    "Dwarven Defender": [{ feature: "Trap Sense (Ex)", fn: l => { if (l < 4) return null;
      const a = l >= 8 ? 2 : 1; return [_sv("Reflex", a, "untyped", "vs traps"), _ac(a, "dodge", "vs traps")]; } }],
    "Extreme Explorer": [
      { feature: "Dodge Bonus", fn: l => l >= 2 ? [_ac(l >= 4 ? 2 : 1, "dodge", "when unencumbered and in light or no armor")] : null },
      { feature: "Trap Sense", fn: l => { const a = Math.floor((l + 1) / 2);
        return [_sv("Reflex", a, "untyped", "vs traps"), _ac(a, "dodge", "vs traps")]; } }],
    "Flux Adept": [{ feature: "Thermoregulation (Su)",
      fn: l => l >= 2 ? [_sv("all", l >= 7 ? 4 : 2, "untyped", "against fire or cold effects")] : null }],
    "Gnome Giant-Slayer": [{ feature: "Favored Enemy (Giant)",
      fn: l => _fivesk(l >= 10 ? 8 : l >= 7 ? 6 : l >= 4 ? 4 : 2, "against giants") }],
    "Highland Stalker": [{ feature: "Skirmish",
      fn: l => l >= 4 ? [_ac(l >= 8 ? 2 : 1, "competence",
        "rounds in which she moves at least 10 feet (until start of next turn); light armor and light load only")] : null }],
    "Jester": [{ feature: "Jester's Audacity",
      fn: l => [_ac(l >= 20 ? 5 : l >= 15 ? 4 : l >= 10 ? 3 : l >= 5 ? 2 : 1, "dodge", null)] }],
    "Nightsong Infiltrator": [
      { feature: "Teamwork Trap Sense", fn: l => { const a = l >= 10 ? 4 : l >= 7 ? 3 : l >= 4 ? 2 : 1;
        return [_sv("Reflex", a, "untyped", "vs traps (allies within 30 ft share this)"),
                _ac(a, "dodge", "vs attacks made by traps (allies within 30 ft share this)")]; } },
      { feature: "Teamwork Infiltration", fn: l => { if (l < 2) return null; const a = l >= 8 ? 4 : 2;
        return ["Balance", "Climb", "Disable Device", "Hide", "Move Silently", "Open Lock", "Search", "Tumble"]
          .map(s => _sk(s, a, "competence", "in a studied area, for 24 hours after 1 hour of study")); } }],
    "Ninja": [
      { feature: "AC Bonus",
        fn: l => l >= 5 ? [_ac(Math.floor(l / 5), "untyped",
          "unarmored, shieldless, and at most light load; applies to touch and flat-footed")] : null },
      { feature: "Acrobatics", fn: l => { if (l < 6) return null; const a = l >= 18 ? 6 : l >= 12 ? 4 : 2;
        return [_sk("Climb", a, "untyped", null), _sk("Jump", a, "untyped", null), _sk("Tumble", a, "untyped", null)]; } }],
    "Scarlet Corsair": [{ feature: "Sailor's Step",
      fn: l => l >= 4 ? [_ac(l >= 8 ? 4 : 2, "dodge", "while aboard a ship in light or no armor")] : null }],
    "Scout": [
      { feature: "Skirmish",
        fn: l => l >= 3 ? [_ac(l >= 19 ? 5 : l >= 15 ? 4 : l >= 11 ? 3 : l >= 7 ? 2 : 1, "competence",
          "rounds in which she moves at least 10 feet (until start of next turn); light armor and light load only")] : null },
      { feature: "Battle Fortitude", fn: l => { if (l < 2) return null;
        const a = l >= 20 ? 3 : l >= 11 ? 2 : 1;
        const cond = "in light or no armor and carrying a light load";
        return [_sv("Fortitude", a, "competence", cond), _init(a, "competence", cond)]; } }],
    "Shadowbane Stalker": [{ feature: "Discover Subterfuge",
      fn: l => { if (l < 2) return null; const a = l >= 8 ? 6 : l >= 5 ? 4 : 2;
        return [_sk("Search", a, "competence", null), _sk("Sense Motive", a, "competence", null)]; } }],
    "Spymaster": [{ feature: "Scrying Defense",
      fn: l => l >= 2 ? [_sv("Will", l, "untyped", "against divination (scrying) spells"),
                         _sk("Spot", l, "untyped", "to notice scrying sensors")] : null }],
    "Streetfighter": [{ feature: "Always Ready",
      fn: l => [_init(l >= 5 ? 3 : l >= 3 ? 2 : 1, "competence", null)] }],
    "Tempest": [{ feature: "Tempest Defense",
      fn: l => [_ac(l >= 5 ? 3 : l >= 3 ? 2 : 1, "untyped",
        "wielding a double weapon or two weapons, in light or no armor")] }],
    "Thayan Knight": [{ feature: "Horrors of Thay",
      fn: l => [_sv("all", l >= 4 ? 4 : 2, "morale", "vs fear effects"),
                _sv("all", l >= 4 ? 2 : 1, "morale", "vs charm effects")] }],
    "Thief-Acrobat": [{ feature: "Agile Fighting",
      fn: l => l >= 2 ? [_ac(l >= 4 ? 2 : 1, "dodge",
        "in light or no armor and light load (+1 higher when fighting defensively or using total defense)")] : null }],
    "Vigilante": [{ feature: "Streetwise", fn: l => { const a = l >= 7 ? 4 : 2;
      return [_sk("Gather Information", a, "competence", null), _sk("Knowledge (local)", a, "competence", null)]; } }],
    "Wild Plains Outrider": [{ feature: "Ride Bonus",
      fn: l => [_sk("Ride", l, "competence", null),
                _sk("Handle Animal", l, "competence", "with his animal companion mount or special mount")] }],
  };

  // Class-FEATURE flat/conditional bonuses (effects-aggregator, 2026-07-01).
  // Collect the structured `bonuses` of every ACQUIRED feature (level_acquired
  // ≤ the character's level in that class) across all applied classes, source-
  // tagged with the feature name, then hand them to the shared categorizers —
  // flat rows feed the direct total, condition-bearing rows become situational
  // notes, exactly like feat bonuses.
  function collectAcquiredFeatureBonuses() {
    if (typeof DB === "undefined" || !DB.isLoaded || !DB.isLoaded()) return [];
    const out = [];
    // One row per class at its class level (featureClasses): a gestalt class on
    // both sides has the features of all its levels.
    const all = featureClasses();
    const seen = new Set();
    for (const c of all) {
      if (!c || !c.className) continue;
      const key = c.className.toLowerCase();
      if (seen.has(key)) continue;   // one lookup per class name
      seen.add(key);
      const lvl = parseInt(c.level, 10) || 0;
      const row = DB.queryOne(
        "SELECT json_extract(data,'$.class_features') AS cf FROM entry " +
        "WHERE type IN ('class','prc') AND name = ? COLLATE NOCASE LIMIT 1",
        [c.className]);
      if (!row || !row.cf) continue;
      let feats;
      try { feats = JSON.parse(row.cf); } catch (e) { continue; }
      if (!Array.isArray(feats)) continue;
      for (const f of feats) {
        if (!f || !Array.isArray(f.bonuses)) continue;
        if ((parseInt(f.level_acquired, 10) || 0) > lvl) continue;  // not yet gained
        for (const b of f.bonuses) {
          // Ability-linked rows (Exemplar Cha-to-Fort/Concentration,
          // Ninja Wis-to-AC) resolve against the live ability mods; the
          // categorizers' marker guard drops whatever stays non-flat.
          let row = b;
          if (typeof DND35 !== "undefined" && DND35.resolveAbilityLinkedBonus) {
            const resolved = DND35.resolveAbilityLinkedBonus(b);
            if (resolved) row = resolved;
          }
          out.push(Object.assign({ source: f.name }, row));
        }
      }
      // Level-scaling features (Trap Sense, favored-enemy, …) — each fn gates
      // on the class level itself and returns the scaled rows (or null).
      const scaleDefs = CLASS_FEATURE_SCALING[c.className];
      if (scaleDefs) for (const def of scaleDefs) {
        const rows = def.fn(lvl);
        if (rows) for (const b of rows) {
          // Ability-linked rows (Divine Grace's Cha/Wis-to-saves) resolve
          // against the live ability mods, exactly like the DB-bonus path.
          let row = b;
          if (typeof DND35 !== "undefined" && DND35.resolveAbilityLinkedBonus) {
            const resolved = DND35.resolveAbilityLinkedBonus(b);
            if (resolved) row = resolved;
          }
          out.push(Object.assign({ source: def.feature }, row));
        }
      }
    }
    return out;
  }
  function getActiveSkillBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeSkillBonuses)
      ? DND35.categorizeSkillBonuses(collectAcquiredFeatureBonuses())
      : { direct: {}, global: 0, situational: [] };
  }
  function getActiveSaveBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeSaveBonuses)
      ? DND35.categorizeSaveBonuses(collectAcquiredFeatureBonuses())
      : { direct: { fort: [], ref: [], will: [] }, situational: [] };
  }
  function getActiveACBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeACBonuses)
      ? DND35.categorizeACBonuses(collectAcquiredFeatureBonuses())
      : { items: [], situational: [] };
  }
  // Class-feature ability-check bonuses (2026-11-27). Rows carry `source` (the
  // feature's name) from collectAcquiredFeatureBonuses.
  function getActiveAbilityCheckBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeAbilityCheckBonuses)
      ? DND35.categorizeAbilityCheckBonuses(collectAcquiredFeatureBonuses())
      : { direct: [], situational: [] };
  }
  // Class-feature grapple bonuses (RQ5 deferral 4).
  function getActiveGrappleBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeGrappleBonuses)
      ? DND35.categorizeGrappleBonuses(collectAcquiredFeatureBonuses())
      : { direct: [], situational: [] };
  }
  function getActiveInitiativeBonuses() {
    return (typeof DND35 !== "undefined" && DND35.categorizeInitiativeBonuses)
      ? DND35.categorizeInitiativeBonuses(collectAcquiredFeatureBonuses())
      : { direct: [], situational: [] };
  }

  // Soulmeld essentia-capacity bonus from class features. Distinct from the
  // save/skill/AC categorizers (capacity isn't one of those bonus types), so it
  // gets its own accessor that the Equipment tab folds into per-slot capacity.
  // Today the only source is the Incarnate's "Expanded Soulmeld Capacity" class
  // feature (MoI): +1 essentia capacity for incarnate soulmelds at 3rd, +2 at
  // 15th. Hardcoded like CLASS_FEATURE_SCALING (the feature text is prose, not
  // structured). Returns the flat bonus to add to each incarnate soulmeld's
  // capacity (0 when no qualifying class).
  function getActiveSoulmeldCapacityBonus() {
    // At the class level (featureClasses): incarnate levels on both gestalt sides add up.
    const all = featureClasses();
    let bonus = 0;
    for (const c of all) {
      if (!c || !c.className) continue;
      if (c.className.toLowerCase() !== "incarnate") continue;
      const lvl = parseInt(c.level, 10) || 0;
      if (lvl >= 15) bonus = Math.max(bonus, 2);
      else if (lvl >= 3) bonus = Math.max(bonus, 1);
    }
    return bonus;
  }

  // PER-SOULMELD capacity bonuses. Unlike the incarnate bonus above, these
  // raise the ceiling for SOME of a character's soulmelds and not others, so
  // they cannot fold into the global base capacity — the consumer has to ask
  // per slot.
  //
  // Totemist, Totem Chakra Bind (MoI p.22): "Any soulmeld bound to your totem
  // chakra has an essentia capacity 1 higher than the normal capacity for your
  // soulmelds", and at 15th it "increases by an additional point". BOUND, not
  // merely shaped in the totem slot — the book hangs it on the bind.
  //
  // The two axes are different levels and it matters: the base capacity comes
  // from CHARACTER level (Table 2-1) while this bonus comes from TOTEMIST
  // level, so a Totemist 15 / Fighter 5 has base 4 (18th-20th band) + 2 = 6.
  // The book prints two worked examples and both are pinned as regressions: a
  // 2nd-level totemist invests up to 2 (base 1 + 1), a 15th-level totemist up
  // to 5 (base 3 + 2).
  function getTotemChakraCapacityBonus() {
    const lvl = getClassLevel('Totemist');
    if (lvl >= 15) return 2;
    if (lvl >= 2) return 1;
    return 0;
  }

  // Necrocarnate, Expanded Necrocarnum Meld Capacity (MoI): "When you attain
  // 9th level, the essentia capacity of each necrocarnum meld you shape
  // increases by 1." Name-scoped — it reaches the necrocarnum melds only — and
  // the entry says in as many words that it STACKS with the incarnate bonus,
  // which is why this is added rather than max'd against it.
  function getNecrocarnumCapacityBonus() {
    return getClassLevel('Necrocarnate') >= 9 ? 1 : 0;
  }

  // ============================================================
  // Class-granted attacks (Warlock's eldritch blast)
  // ============================================================
  //
  // Eldritch blast is an at-will ranged touch attack that scales with class
  // level, so it belongs in the attack table like a weapon rather than buried
  // in the class-features list (report rms3g7dhx-iylf). Damage is read out of
  // the class_table's `special` column, so a re-walk that renumbers the
  // progression is picked up with no code change. Two notations:
  //   Warlock (CArc)              ABSOLUTE — "Eldritch blast 3d6"
  //   Enlightened Spirit (CMage)  DELTA    — "Eldritch blast +2d6", which is
  //                               the TOTAL bonus at that level, not a
  //                               per-row increment, so take the highest
  //                               rather than summing.
  // Scope per Ryan (2026-07-31): 60 ft., x2 crit, damage straight off the
  // class feature. Invocation-modified blasts (essences and blast shapes,
  // which change damage type, area and save DC) are deliberately NOT
  // modelled — the player edits the row for those.
  const ELDRITCH_BLAST_RE = /eldritch blast\s+(\+?)(\d+)(d\d+)/i;

  // Blast dice + the effective level they were read at. The base class's row
  // is looked up at its EFFECTIVE level (effectiveInvocationLevel), which is
  // what makes CArc p.18 work: a Warlock 10 / Loremaster 10 reads Table 1-1's
  // 20th-level row and blasts 9d6. Enlightened Spirit's "+Nd6" is a separate
  // class feature rather than a level-stack, so it's added on top.
  function eldritchBlastDamage() {
    let base = null, die = 'd6', bonus = 0, atLevel = 0;
    for (const e of classPool()) {   // union — both gestalt sides
      if (!e.classId) continue;
      const table = fetchClassTable(e.classId);
      if (!table) continue;
      const isInvoClass = INVOCATION_USING_CLASSES.has(e.className);
      const lvl = isInvoClass ? effectiveInvocationLevel(e) : Number(e.level);
      for (const row of table) {
        if (Number(row.level) > lvl) continue;
        const m = ELDRITCH_BLAST_RE.exec(String(row.special || ''));
        if (!m) continue;
        const n = parseInt(m[2], 10);
        if (m[1] === '+') bonus = Math.max(bonus, n);
        else {
          if (base == null || n > base) { base = n; die = m[3]; }
          atLevel = Math.max(atLevel, lvl);
        }
      }
    }
    // A +Nd6 advancer with no base class grants nothing on its own.
    if (base == null) return null;
    return { damage: `${base + bonus}${die}`, effectiveLevel: atLevel };
  }

  // Keep the Special Abilities blast line in step with the attack row.
  //
  // ⚠ Rewriting it inside populateSpecialAbilities is NOT enough, and the
  // reason is the ORDER classes get applied in. That function runs for the
  // class being applied, so it refreshes the warlock's line only when the
  // WARLOCK is re-applied. Apply Warlock 12 first and Hellfire Warlock after —
  // the ordinary way a character is built — and the advancer's apply touches
  // only its own entries, leaving the warlock line frozen at the pre-advancer
  // 6d6 while the attack row moved to 7d6. Caught by ADV7 after I had
  // "verified" the fix against the one order that happened to work.
  //
  // Riding `classes-changed` (via syncClassGrantedAttacks) covers every order,
  // both apply directions, and removal.
  function syncBlastSpecialAbility(blast) {
    const container = document.getElementById('special-abilities-container');
    if (!container || !blast) return;
    container.querySelectorAll('.special-ability-entry').forEach((ta) => {
      const from = ta.dataset.fromClass;
      if (!from || !INVOCATION_USING_CLASSES.has(from)) return;
      const cur = String(ta.value || '');
      const m = ELDRITCH_BLAST_RE.exec(cur);
      // Absolute notation only — a "+Nd6" delta belongs to another class.
      if (!m || m[1] === '+') return;
      const next = cur.replace(ELDRITCH_BLAST_RE,
        (whole) => whole.replace(/\d+d\d+/, blast.damage));
      if (next !== cur) {
        ta.value = next;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  }

  function syncClassGrantedAttacks() {
    if (typeof Character === 'undefined' ||
        typeof Character.upsertClassAttack !== 'function') return;
    const blast = eldritchBlastDamage();
    syncBlastSpecialAbility(blast);
    // Equivalent SPELL level — "one-half the warlock's class level (round
    // down), with a minimum spell level of 1st and a maximum of 9th"
    // (CArc p.8). Worth surfacing: it drives spell resistance, dispel checks
    // and the Concentration DC to cast defensively, none of which the damage
    // figure tells you. Uses the same effective level as the damage row.
    const eqLvl = blast
      ? Math.max(1, Math.min(9, Math.floor(blast.effectiveLevel / 2))) : 0;
    Character.upsertClassAttack('Warlock:Eldritch Blast', blast ? {
      name: 'Eldritch Blast',
      damage: blast.damage,
      crit: '×2',
      range: '60 ft.',
      type: 'Magic',
      notes: 'Ranged touch attack, at will, no save. Spell-like ability — '
           + 'provokes attacks of opportunity; subject to spell resistance. '
           + `Equivalent spell level ${eqLvl}. Half damage to objects. `
           + 'Invocation essences/shapes not applied.',
      calcAbility: 'DEX',
      // A ranged touch attack: prone's -4 (melee-only) and Power Attack do
      // not reach it (report rmwq0eoqi-ik8v).
      calcKind: 'ranged',
    } : null);
  }

  // ============================================================
  // "Follow a class" for MANUALLY-added Spells sub-tabs
  // ============================================================
  //
  // A sub-tab added with the "+ Spellcasting" / "+ Psionics" / … buttons
  // opens blank — every slot, count and level typed by hand. The picker
  // already knows how to fill each panel type from a class_table; this
  // exposes that machinery so a hand-made panel can point at a class and
  // level and be populated the same way (report rms3ljwel-97us). Useful
  // for the cases the class picker can't infer: a creature's innate
  // casting, an NPC block, a homebrew progression borrowed from a class.
  //
  // Panel types with no per-class progression machinery (epic, SLA) are
  // deliberately absent — there's nothing to follow.

  const FOLLOWABLE_PANEL_TYPES = new Set([
    'spellcasting', 'psionics', 'maneuvers', 'invocations',
    'binding', 'shadowcaster',
  ]);

  // Class names offerable for a given panel type, sorted. Cached — the
  // control is rebuilt on every addCaster and the spellcasting list needs a
  // table scan.
  const _followableCache = new Map();

  function getFollowableClasses(panelType) {
    if (!FOLLOWABLE_PANEL_TYPES.has(panelType)) return [];
    if (_followableCache.has(panelType)) return _followableCache.get(panelType);
    const fromSet = (s) => [...s].sort();
    let list;
    if (panelType === 'psionics')          list = fromSet(PSIONIC_CLASSES);
    else if (panelType === 'maneuvers')    list = fromSet(MARTIAL_ADEPT_CLASSES);
    else if (panelType === 'invocations')  list = fromSet(INVOCATION_USING_CLASSES);
    else if (panelType === 'binding')      list = fromSet(VESTIGE_USING_CLASSES);
    else if (panelType === 'shadowcaster') list = fromSet(MYSTERY_USING_CLASSES);
    else {
      // Spellcasting: any class whose table carries a real spells_per_day
      // ARRAY. Note the TWO-ARGUMENT json_type(value, path) — the one-arg
      // json_type(json_extract(...)) form throws "malformed JSON" on the
      // advancer PrCs, whose spells_per_day is the plain string "+1 level
      // of existing arcane spellcasting class" and so isn't re-parseable as
      // JSON. Those PrCs have no native progression anyway, so excluding
      // them is correct as well as necessary.
      const out = new Set();
      try {
        const rows = DB.query(
          "SELECT DISTINCT e.name AS name FROM entry e, "
          + "json_each(json_extract(e.data, '$.class_table')) t "
          + "WHERE e.type IN ('class','prc') "
          + "AND json_type(t.value, '$.spells_per_day') = 'array' "
          + "ORDER BY e.name COLLATE NOCASE") || [];
        for (const r of rows) {
          if (classIndex.has((r.name || '').toLowerCase())) out.add(r.name);
        }
      } catch (e) {
        // Don't swallow: an empty dropdown with no explanation is exactly
        // the failure that hid this query's first version being broken.
        console.warn('[class-picker] followable-class query failed:', e);
      }
      list = [...out].sort();
    }
    _followableCache.set(panelType, list);
    return list;
  }

  // Force the panel's class-managed fields to accept a rewrite. The count
  // populators respect user edits (they only write a blank or still-marked
  // field), which is right for automatic sync but wrong here — the player
  // explicitly asked for this class's numbers.
  function _claimPanelFields(panel, className, selectors) {
    for (const sel of selectors) {
      const el = panel.querySelector(sel);
      if (el) el.dataset.fromClass = className;
    }
  }

  // Populate `panel` from `className` at `level`. Returns a short status
  // string on success, or null when the class has nothing for this panel.
  function fillPanelFromClass(panel, className, level) {
    if (!panel || !className) return null;
    const lvl = Math.max(1, Math.min(20, parseInt(level, 10) || 0));
    if (!lvl) return null;
    const cls = lookupClass(className);
    if (!cls) return null;
    const classId = cls.class_id;
    const type = panel.dataset.casterType;

    if (type === 'spellcasting') {
      const sc = getSpellcastingDataAtLevel(classId, lvl);
      if (!sc) return null;
      const offset = getSpellLevelOffset(cls.class, sc.spd.length);
      upsertSpellcastingPanel(cls.class, lvl, sc, offset, panel);
      return `${cls.class} ${lvl} progression applied`;
    }
    if (type === 'psionics') {
      _claimPanelFields(panel, cls.class,
        ['.psi-pp-base', '.psi-powers-known', '.psi-max-level', '.psi-ability']);
      const ml = panel.querySelector('.psi-manifester-level');
      if (ml) { ml.value = String(lvl); ml.dispatchEvent(new Event('input', { bubbles: true })); }
      populatePsionicPanelCounts(panel, cls.class, lvl, classId);
      return `${cls.class} ${lvl} progression applied`;
    }
    if (type === 'maneuvers') {
      _claimPanelFields(panel, cls.class,
        ['.tom-init-level', '.tom-known', '.tom-readied', '.tom-stances']);
      const il = panel.querySelector('.tom-init-level');
      if (il) { il.value = String(lvl); il.dispatchEvent(new Event('input', { bubbles: true })); }
      populateManeuverPanelCounts(panel, cls.class, lvl);
      return `${cls.class} ${lvl} progression applied`;
    }
    if (type === 'invocations') {
      _claimPanelFields(panel, cls.class,
        ['.invo-caster-level', '.invo-known-count', '.invo-highest-grade']);
      makeClassFieldSetter(panel, cls.class)('.invo-caster-level', String(lvl));
      populateInvocationPanelCounts(panel, cls.class, lvl, classId);
      panel.dataset.invoClass = cls.class;
      return `${cls.class} ${lvl} progression applied`;
    }
    if (type === 'binding') {
      _claimPanelFields(panel, cls.class, ['.bind-level', '.bind-max-vestige']);
      makeClassFieldSetter(panel, cls.class)('.bind-level', String(lvl));
      populateBinderPanelCounts(panel, cls.class, lvl, classId);
      return `${cls.class} ${lvl} progression applied`;
    }
    if (type === 'shadowcaster') {
      _claimPanelFields(panel, cls.class, ['.sh-caster-level']);
      makeClassFieldSetter(panel, cls.class)('.sh-caster-level', String(lvl));
      return `${cls.class} ${lvl} caster level applied`;
    }
    return null;
  }

  // Class features that add an ability bonus to TOUCH AC only. These can't
  // ride the normal AC channels: those add to the full AC total, and this one
  // is touch-exclusive AND capped, so character.js applies it after the AC
  // totals resolve.
  //
  // Wilder — Elude Touch (Ex), XPH p.28, 2nd level: "She gains a bonus to
  // Armor Class against all touch attacks equal to her Charisma bonus;
  // however, her touch AC can never exceed her Armor Class against normal
  // attacks." Bonus, so a negative modifier contributes nothing.
  const TOUCH_AC_ABILITY_FEATURES = [
    { className: 'Wilder', minLevel: 2, ability: 'CHA',
      label: 'Wilder Elude Touch', capToNormalAC: true },
  ];

  function getTouchACFeatures() {
    const out = [];
    for (const spec of TOUCH_AC_ABILITY_FEATURES) {
      const lvl = classPool()
        .filter(e => e.className && !e.custom
          && e.className.toLowerCase() === spec.className.toLowerCase())
        .reduce((m, e) => Math.max(m, parseInt(e.level, 10) || 0), 0);
      if (lvl >= spec.minLevel) out.push(Object.assign({}, spec));
    }
    return out;
  }

  // Expose for testing + integration with future Character module wrappers.
  window.ClassPicker = {
    // The classes whose levels count (a dormant one is left out, see sideArray): what the
    // Build Timeline, its hit points and the audit's history checks are built from.
    // getHeld has every entry, dormant ones included.
    getState: () => countedEntries(pickedClasses).slice(),
    getHeld: apiGetHeld,
    setDormant: setClassDormant,
    setRecalled: setClassRecalled,
    whyNotDormant: apiWhyNotDormant,
    classForCasterPanel,
    // Race-picker calls it after spawning or removing a racial "powers" panel, so
    // a race pick alone fills the panel's level and counts (round 7: they stayed
    // blank until the next class change).
    refreshVirtualCasters,
    // And the whole pillar pass, for a race that joins a class's panel.
    refreshAllSpellTabs,
    // One row per CLASS, at its class level: a class on both gestalt sides is one row
    // with its levels added (classPool). For readers of "levels in X" (feat
    // prerequisites; spell resistance, companions and metamagic could follow). getState()
    // and getStateB() stay the per-side entries, which is what history and saves count.
    getClasses: apiGetClasses,
    // Which class levels each entry holds, and the same-level overlaps the Side B row
    // warns about. Pure over the arrays given; exposed for the suites.
    classSpansOf,
    gestaltOverlaps,
    getActiveSpeedBonuses,
    getActiveSkillBonuses, getActiveSaveBonuses, getActiveACBonuses,
    getActiveAbilityCheckBonuses,
    getActiveGrappleBonuses,
    getActiveInitiativeBonuses, getActiveSoulmeldCapacityBonus,
    getTotemChakraCapacityBonus, getNecrocarnumCapacityBonus,
    getTouchACFeatures,
    getFollowableClasses, fillPanelFromClass,
    getStateB: () => countedEntries(pickedClassesB).slice(),
    // The creature's natural armor, from its sources (race + classes +
    // templates), never off #ac-natural. The one implementation; the template
    // picker's use-higher rule calls it too.
    creatureNaturalArmor,
    // race-picker calls this after a race change (a monster class takes the size back).
    reassertMonsterSize,
    // A racial class's level, the standard levels it has granted and its class level
    // (race-picker's "11 + class level" SR reads it), or null.
    racialClassStanding,
    // The epic attack and save bonuses inside #bab-1 / the base saves (ELH p.6).
    epicBonuses,
    isGestalt: () => gestalt,
    setGestalt: apiSetGestalt,
    setActiveSide: apiSetActiveSide,
    getActiveSide: () => activeSide,
    findEntry: findClassEntry,
    removeClass,
    clearAll: clearAllClasses,
    // Total character level: sums class levels incl. the synthetic racial-HD
    // entry, and takes max(side A, side B) under gestalt rather than summing.
    // Consumed by feat-prereqs.js for "Character level 6th" requirements.
    totalCharacterLevel,
    // Math, exposed for the play-feel suite's synthesis invariants (the
    // double-dip canary). Pure functions over level/prog entry arrays.
    aggregateTotals,
    gestaltTotals,
    powerResistanceAt: (classId, level) =>
      getSpellResistanceValue(classId, fetchClassTable(classId), level, 'power'),
    spellResistanceAt: (classId, level) =>
      getSpellResistanceValue(classId, fetchClassTable(classId), level),
    levelsWithoutHitDice,
    levelsBeyondHitDice,
    grantsHitDie,
    // Class-feature replacement matching (ACF / sub-level strikethrough).
    // Pure over (label, Map<token, meta>) — exposed for the test suite.
    findReplacement,
    // How much of a matched label a substitution level takes (full / k of N /
    // partly), pure over (cumulative entry, meta, level). Also for the suite.
    replacementExtent,
    // Creature-as-race racial Hit Dice (see creature-race-picker.js).
    addRacialHD,
    removeRacialHD,
    hasMonsterClassFor,
    // The Hit Dice a creature ability's save DC halves, and the race-and-class double
    // count the chip warns about (ability-dc.js).
    racialHitDice, classHitDice, racialDoubleCount,
    // Custom classes (custom-class.js is the form and the name guard). Removed
    // with removeClass, like any class.
    addCustomClass,
    convertCustomToDb,
    isCustomClass: (name) => !!customDefinition(name),
    getCustomClass: apiGetCustomClass,
    // Re-point class-skill checkboxes at the current (last-in-timeline) class
    // and stamp prior-class markers. Exposed for the timeline + tests.
    reconcileCurrentClassSkills,
    getCurrentClassName, getCurrentClassNames,
    getClassLevel, getMonkUnarmedDamage,
    // Recompute every maneuver panel's IL (incl. the racial-initiation pass).
    // Called by race-picker after spawning a racial maneuvers panel so a
    // Valkyrie applied on top of existing swordsage levels stacks immediately.
    refreshManeuverTabs: refreshAllManeuverTabs,
    // Reconcile feat-granted spell access (Mother Cyst). Called from
    // recalcAll — feats have no dedicated change event, and this is
    // idempotent, so riding the recalc keeps it current.
    syncFeatSpellAdditions,
    // Post-load: re-derive invocation/maneuver/mystery/psionic counts once
    // their panels exist, self-healing the auto-fill markers lost on save.
    reconcileClassPillars,
    // Cross-class caster-level rule (six PrCs; see crossClassCasterLevel).
    // `setCasterLevelCountsAlt` is how the spellcasting panel's RAW/RAI
    // toggle reaches the computation — the flag is a TABLE RULING and so
    // lives on the character's class entry, not on the class in the DB.
    getCasterLevelRule,
    // Recompute + write every cross-class caster level. Exposed for the tests
    // and for whatever eventually fixes the load path (see reconcileClassPillars
    // for why it is not wired there yet).
    applyCrossClassCasterLevels,
    // app.js recalcAll: a feat or race edit changes the essentia / soulmeld / bind
    // totals with no class change.
    refreshMeldshapingCounts: refreshAllMeldshaping,
    // equipment.js recalcSoulmelds: warn on a Bound slot whose chakra is not open.
    openChakras,
    // Read-only: what the rule computes for one class, without writing it.
    // Returns {total, parts, counts} or null.
    computeCasterLevel(className) {
      const e = classPool().find(x => x.className === className);
      const rule = e && getCasterLevelRule(className);
      if (!rule) return null;
      return crossClassCasterLevel(e, rule, !!e.clCountsAlt);
    },
    setCasterLevelCountsAlt(className, on) {
      const e = classPool().find(x => x.className === className);
      if (!e) return false;
      e.clCountsAlt = !!on;
      // Sync the checkbox too. The model is what the COMPUTATION reads, but
      // the checkbox is what SAVE reads (spells.js collects
      // `casters[].clCountsAlt` off `.sc-cl-alt`), so setting one without the
      // other gives the value two in-session states and persists the wrong
      // one. Caught by ADV5: the ruling computed 23 and saved as false.
      const panel = findExistingCasterPanel('spellcasting', className);
      const rule = getCasterLevelRule(className);
      if (panel && rule) ensureCasterLevelAltControl(panel, e, rule);
      return true;
    },
  };
})();
