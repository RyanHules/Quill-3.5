// feat-prereqs.js — Best-effort parser for D&D 3.5 feat prerequisite
// strings, plus a checker that evaluates parsed atoms against the
// current character state. Used by:
//   - feat-picker.js info panel (live ✓/✗/? markers on each atom)
//   - feats.js Feats-tab rows (per-feat indicator beside each row)
//
// Phase A — present-tense only. We compare against current totals,
// which means we miss "had STR 14 at the time, has STR 12 now after
// Cat's Grace wore off" mid-build cases. Phase B (after the level-
// history substrate ships) will replay the same parser/checker
// against per-level state snapshots.
//
// Warn-only — never blocks. Lots of prereqs are unparseable free-
// text class features ("ability to wild shape", "skirmish or sneak
// attack ability", "arrow of death class feature") that fall back
// to "?" markers; DM rulings, ACFs, and EITR homebrew also routinely
// invalidate the parsed result.

const FeatPrereqs = (function () {
  // ---- Parser --------------------------------------------------------
  //
  // Returns a list of atoms — each is `{ kind, ...payload, raw }`.
  // Kinds: 'ability', 'bab', 'casterLevel', 'classLevel', 'castSpells',
  // 'skill', 'feat', 'alignment', 'unparsed'.
  //
  // The prereq string is normalized then split on commas / semicolons,
  // and each fragment is matched against a series of regexes in
  // priority order. Anything that doesn't match emits an 'unparsed'
  // atom carrying the raw text so the UI can show a "?" marker.

  const ABILITIES = ['STR','DEX','CON','INT','WIS','CHA'];
  // Books spell the ability out about as often as they abbreviate it
  // ("Constitution 13" on Disease Immunity, "Intelligence 13+" on
  // Inscribe Rune). Without these the fragment fell through to the
  // generic class-level pattern and rendered "✗ no levels in
  // Constitution" — a confident, wrong ✗ on very common feats.
  const ABILITY_FULL = {
    STRENGTH: 'STR', DEXTERITY: 'DEX', CONSTITUTION: 'CON',
    INTELLIGENCE: 'INT', WISDOM: 'WIS', CHARISMA: 'CHA',
  };
  // Long forms first: alternation is left-biased, and "Str" would
  // otherwise win the first position and strand "ength 13".
  const ABILITY_RX_PARTS =
    [...Object.keys(ABILITY_FULL), ...ABILITIES].join('|');

  // "Ability to cast 3rd-level arcane spells" and its many phrasings.
  // Kept as a named constant because parse() also needs it to decide
  // whether an " or " inside a fragment is an alternation to split
  // ("Spell Focus (evocation) or evoker level 1st") or part of the
  // spell clause itself ("9th-level arcane or divine spells",
  // "2nd-level or higher arcane spells") — those must NOT be split.
  // Covers: ability/able to · an optional adverb ("spontaneously") ·
  // cast/manifest · "at least one" · "or higher" · a two-flavor tail ·
  // spell(s)/power(s).
  const CAST_SPELLS_RX =
    /\b(?:ability|able)\s+to\s+(?:\w+ly\s+)?(cast|manifest)\s+(?:at\s+least\s+one\s+)?(\d+)(?:st|nd|rd|th)?[\s-]+level\s+(?:or\s+higher\s+)?(arcane|divine|psionic)?(?:\s+or\s+(?:arcane|divine|psionic))?\s*(?:spells?|powers?)/i;

  // A deity's name as prereqs print it: capitalised words, which may carry
  // diacritics, dots and hyphens ("Selûne", "St. Cuthbert", "Tem-Et-Nu").
  const DEITY_WORD = "[A-Z\\u00C0-\\u024F][^\\s,;]*";
  const DEITY_NAME = `${DEITY_WORD}(?:\\s+${DEITY_WORD})*`;
  const DEITY_NAME_RX = new RegExp(`^${DEITY_NAME}$`);

  // Each pattern: regex + builder function (match → atom).
  const PATTERNS = [
    // "Caster level 5th" / "manifester level 3rd" / "arcane caster
    // level 6th" / "Divine caster level 5th". Matched FIRST so it
    // doesn't get caught by the more generic "Class level N" pattern.
    // The optional "spell" prefix picks up the "Spellcaster level 11th+"
    // / "arcane spellcaster level 7th" spellings — `\b` sits before the
    // whole word, so a bare `(?:caster)` never matched those.
    {
      rx: /\b(arcane|divine|psionic)?\s*(?:spell)?(?:caster|manifester)\s+level\s+(\d+)(?:st|nd|rd|th)?\+?/i,
      build: (m) => ({
        kind: 'casterLevel',
        flavor: m[1] ? m[1].toLowerCase() : 'any',
        level: parseInt(m[2], 10),
      }),
    },
    // "Character level 6th" / "character level 3rd". MUST precede the
    // generic class-level pattern, which would otherwise capture
    // "Character" as a class name and report "no levels in Character"
    // on all 33 feats that use this phrasing.
    {
      rx: /\bcharacter\s+level\s+(\d+)(?:st|nd|rd|th)?\+?/i,
      build: (m) => ({ kind: 'characterLevel', level: parseInt(m[1], 10) }),
    },
    // "base attack bonus +6" — also matches "BAB +N".
    {
      rx: /\b(?:base\s+attack\s+bonus|BAB)\s*\+?(\d+)/i,
      build: (m) => ({ kind: 'bab', value: parseInt(m[1], 10) }),
    },
    // "Ability to cast 3rd-level [arcane|divine] spells" / similar.
    {
      rx: CAST_SPELLS_RX,
      build: (m) => ({
        kind: 'castSpells',
        level: parseInt(m[2], 10),
        // "manifest" is always psionic even when the text doesn't say so
        // ("ability to manifest 9th-level powers").
        flavor: m[3] ? m[3].toLowerCase()
                     : (/^manifest$/i.test(m[1]) ? 'psionic' : 'any'),
      }),
    },
    // Skill ranks — "Skill 9 ranks" / "Skill (subtype) 5 ranks".
    // Order matters: the skill name itself can contain a parenthetical
    // (Knowledge (the planes), Craft (alchemy), etc.), so the regex
    // greedily captures everything before "N ranks".
    {
      rx: /\b([A-Z][\w']*(?:\s+\([^)]+\))?(?:\s+[A-Z]\w*)?)\s+(\d+)\s+ranks?\b/,
      build: (m) => ({
        kind: 'skill',
        skill: m[1].trim(),
        ranks: parseInt(m[2], 10),
      }),
    },
    // Class level — "Warmage level 4th" / "Fighter level 6" / "5th-level
    // Wizard". Matched AFTER caster-level so "Caster level 5th" doesn't
    // false-match as if "Caster" were a class.
    {
      rx: /\b([A-Z]\w+(?:\s+[A-Z]\w+)?)\s+level\s+(\d+)(?:st|nd|rd|th)?\+?/i,
      build: (m) => ({
        kind: 'classLevel',
        className: m[1].trim(),
        level: parseInt(m[2], 10),
      }),
    },
    {
      rx: /\b(\d+)(?:st|nd|rd|th)?-level\s+([A-Z]\w+)/i,
      build: (m) => ({
        kind: 'classLevel',
        className: m[2].trim(),
        level: parseInt(m[1], 10),
      }),
    },
    // Bare class-name + level — e.g. "Wizard 5", "Cleric 3+". Anchored
    // to the full fragment so it doesn't false-match substrings, and
    // excludes ability names via negative lookahead so "Str 13" still
    // routes to the ability pattern below.
    {
      rx: new RegExp(
        `^(?!(?:${ABILITY_RX_PARTS})\\b)` +
        `([A-Z]\\w+(?:\\s+[A-Z]\\w+)?)\\s+(\\d+)(?:st|nd|rd|th)?\\+?$`,
        'i'
      ),
      build: (m) => ({
        kind: 'classLevel',
        className: m[1].trim(),
        level: parseInt(m[2], 10),
      }),
    },
    // Ability scores — "Str 13", "Dex 13", "Con 14" etc. After the
    // longer-form patterns above so e.g. "Cha 15" doesn't false-match
    // as "Caster level Cha 15" garbage.
    {
      rx: new RegExp(`\\b(${ABILITY_RX_PARTS})\\s+(\\d+)`, 'i'),
      build: (m) => {
        const k = m[1].toUpperCase();
        return {
          kind: 'ability',
          ability: ABILITY_FULL[k] || k,   // "CONSTITUTION" → "CON"
          value: parseInt(m[2], 10),
        };
      },
    },
    // Patron deity (report rmvtqzce0-7ydm) — "patron deity Shar", "Your
    // patron deity must be Hleid", Dragon Magic's bare "deity Bahamut",
    // "Lolth as patron deity". Names keep their diacritics and dots
    // ("Selûne", "St. Cuthbert"), hence a token class wider than \w.
    {
      rx: new RegExp(`^(?:[Yy]our\\s+)?[Pp]atron\\s+deity\\s+(?:must\\s+be\\s+|is\\s+)?(${DEITY_NAME})$`),
      build: (m) => ({ kind: 'deity', names: [m[1].trim()] }),
    },
    {
      rx: new RegExp(`^[Dd]eity\\s+(${DEITY_NAME})$`),
      build: (m) => ({ kind: 'deity', names: [m[1].trim()] }),
    },
    {
      rx: new RegExp(`^(${DEITY_NAME})\\s+as\\s+(?:your\\s+)?patron\\s+deity$`),
      build: (m) => ({ kind: 'deity', names: [m[1].trim()] }),
    },
    // "Patron deity." alone, "Must choose a single deity to worship" —
    // any deity will do, but you must have one.
    {
      rx: /^(?:[Pp]atron\s+deity|[Mm]ust\s+(?:have|choose)\s+a\s+(?:single\s+)?(?:patron\s+)?deity(?:\s+to\s+worship)?)$/,
      build: () => ({ kind: 'deity', names: [] }),
    },
    // Alignment — "Evil alignment" / "Chaotic alignment" / "Any chaotic"
    {
      rx: /\b(lawful|chaotic|good|evil|neutral)(?:\s+(lawful|chaotic|good|evil|neutral))?\s+alignment/i,
      build: (m) => ({
        kind: 'alignment',
        parts: [m[1], m[2]].filter(Boolean).map(s => s.toLowerCase()),
      }),
    },
    // L6 (2026-05-17 play-feel pass): "Proficiency with weapon" /
    // "Proficient with weapon" — Weapon Focus, Improved Critical,
    // Weapon Specialization, etc. The placeholder "weapon" is filled
    // in at feat-pick time (e.g. Weapon Focus (Longsword)); the prereq
    // itself doesn't name the specific weapon. We treat it as
    // "satisfied" when the character has any class that grants broad
    // weapon proficiency (Fighter, Paladin, etc.) and "unknown"
    // otherwise — the user picks the specific weapon and the check is
    // only as smart as the class taxonomy can be without DB metadata.
    // Also "Proficiency with selected weapon" (the PHB's own wording on
    // Greater Weapon Focus and kin, 8 feats) and "...selected piercing
    // weapon" (PH2) — these used to fall through to the feat fallback and
    // render "? not a known feat name".
    {
      rx: /\bprofic(?:ient|iency)\s+with\s+(?:the\s+)?(?:(?:selected|chosen)\s+)?(?:(?:piercing|slashing|bludgeoning|light|reach)\s+)?weapon\b/i,
      build: () => ({ kind: 'weaponProficiency' }),
    },
  ];

  // "The same specialization as the feat being checked." The books write it
  // a dozen ways — "Weapon Focus with selected weapon", "Spell Focus in the
  // school selected", "Spell Focus in chosen school", "Weapon Focus (chosen
  // weapon)", "(weapon to be chosen)", "(crossbow type to be selected)" —
  // ~45 fragments across ~30 feats. Before this they either rendered "?"
  // ("not a known feat name") or, worse, a confident ✗: the parenthesised
  // form was checked as if "chosen weapon" were the name of a weapon.
  // The base name must start with a capital and hold no parens, so a
  // lower-case clause ("specialist wizard in chosen school") never becomes
  // an invented feat.
  const SAME_SPEC_RXS = [
    /^([A-Z][\w'’\- ]*?)\s+(?:with|in|for)\s+(?:the\s+)?(?:selected|chosen|same)\b[\w\s\-]*$/,
    /^([A-Z][\w'’\- ]*?)\s+(?:with|in)\s+the\s+[\w\-]+(?:\s+[\w\-]+)?\s+(?:selected|chosen|to\s+be\s+(?:chosen|selected))$/,
    /^([A-Z][\w'’\- ]*?)\s*\(([^)]*\b(?:selected|chosen|same)\b[^)]*)\)$/,
  ];
  function sameSpecAtom(frag) {
    for (const rx of SAME_SPEC_RXS) {
      const m = frag.match(rx);
      if (m) return { kind: 'feat', name: m[1].trim(), sameSpec: true, raw: frag };
    }
    return null;
  }

  // Classes that grant proficiency with all simple AND martial weapons
  // — the broad-strikes set. If the character has any of these as a
  // class, "Proficiency with weapon" is treated as satisfied for the
  // common Weapon Focus / Greater Weapon Focus / Improved Critical
  // cases. Not exhaustive (e.g. Samurai is in Complete Warrior; PrCs
  // that add proficiencies are not listed); the checker degrades
  // gracefully to 'unknown' for anyone else, so misses are non-fatal.
  const MARTIAL_PROFICIENT_CLASSES = new Set([
    'Fighter', 'Paladin', 'Ranger', 'Barbarian', 'Hexblade',
    'Knight', 'Marshal', 'Samurai', 'Swashbuckler', 'Scout',
    'Warblade', 'Crusader', 'Swordsage', 'Duskblade',
    // Specific divine + arcane classes that grant martial weapons
    // via deity or alignment also slot in here.
    'Soulborn', 'Totemist', 'Incarnate',
  ]);

  function parse(rawText) {
    if (!rawText) return [];
    const text = String(rawText).trim();
    if (!text || text === '-' || text === '—' || /^none$/i.test(text)) {
      return [];
    }
    // Split on commas + semicolons. We keep the original fragment text
    // on each atom so we can show it in tooltips and so unparsed atoms
    // can carry their raw form for display.
    const pieces = text.split(/\s*[,;]\s*/)
      // Strip trailing periods, and a leading "or " left behind when a
      // book writes an alternation across commas ("Crusader, Swordsage,
      // or Warblade level 1+") — without this the third fragment parsed
      // as a class literally named "or Warblade". `or` remembers it was
      // there: the deity-list absorption below needs to know.
      .map(f => ({
        raw: f,
        or: /^\s*or\s+/i.test(f),
        frag: f.replace(/^or\s+/i, '').replace(/\.\s*$/, '').trim(),
      }))
      .filter(p => p.frag);
    const fragments = pieces.map(p => p.frag);
    const startsWithOr = pieces.map(p => p.or);
    const rawFragments = pieces.map(p => p.raw);
    const atoms = [];
    for (let i = 0; i < fragments.length; i++) {
      const frag = fragments[i];
      // A deity LIST the comma split shreds: "patron deity Eldath,
      // Mielikki, or Silvanus" arrives as three fragments. Absorb the bare
      // names that follow, but only when the run ends in an "or <name>"
      // fragment — that "or" is what proves it is one list ("patron deity
      // Tyr, War domain" must not swallow the domain).
      const head = parseFragment(frag);
      if (head.kind === 'deity' && head.names.length) {
        let j = i + 1;
        while (j < fragments.length && DEITY_NAME_RX.test(fragments[j]) &&
               !startsWithOr[j]) j++;
        if (j < fragments.length && startsWithOr[j] && DEITY_NAME_RX.test(fragments[j])) {
          const names = [...head.names, ...fragments.slice(i + 1, j + 1)];
          atoms.push({ ...head, names, raw: rawFragments.slice(i, j + 1).join(', ').trim() });
          i = j;
          continue;
        }
      }
      // "Greater Spell Focus and Spell Focus in the school selected" (ELH
      // Epic Spell Focus; CW's Epic Weapon Focus) is two requirements joined
      // by "and". Split ONLY when the right side is a same-specialization
      // clause — "and" is too common inside other clauses to split blind.
      const andM = frag.match(/^([A-Z][\w'’\- ]*?)\s+and\s+(.+)$/);
      if (andM && sameSpecAtom(andM[2].trim())) {
        atoms.push(parseFragment(andM[1].trim()));
        atoms.push(parseFragment(andM[2].trim()));
        continue;
      }
      // "A or B" alternation — satisfied if EITHER side is. Skipped when
      // the "or" belongs to a cast-spells clause ("9th-level arcane or
      // divine spells"), which is one requirement, not two.
      if (!CAST_SPELLS_RX.test(frag)) {
        const alts = splitAlternatives(frag);
        // Only keep the split when EVERY branch parses to something
        // real. An unparsed branch means the "or" wasn't a requirement
        // boundary at all — "sneak attack +2d6 or sudden strike +2d6",
        // "size Large or larger", "lay on hands or wholeness of body
        // class feature" — and splitting there just doubles the "?"
        // chips, or worse invents a feat named "Ability to cast arcane
        // spells as a bard". Falling back re-parses the fragment whole,
        // which is exactly the pre-alternation behavior.
        if (alts.length > 1) {
          const options = alts.map(parseFragment);
          if (options.every(o => o.kind !== 'unparsed')) {
            atoms.push({ kind: 'anyOf', options, raw: frag });
            continue;
          }
        }
      }
      atoms.push(parseFragment(frag));
    }
    return atoms;
  }

  // Split a fragment on " or " — but only at parenthesis depth 0. A book
  // that writes "Weapon Focus (warhammer or light hammer)" means ONE feat
  // with a choice inside it, not two requirements; a naive split yields
  // the mangled pair ["Weapon Focus (warhammer", "light hammer)"].
  // Returns [frag] when there's nothing to split.
  function splitAlternatives(frag) {
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < frag.length; i++) {
      const ch = frag[i];
      if (ch === '(') { depth++; continue; }
      if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
      if (depth !== 0) continue;
      const m = /^\s+or\s+/i.exec(frag.slice(i));
      if (m) {
        parts.push(frag.slice(start, i));
        i += m[0].length - 1;
        start = i + 1;
      }
    }
    parts.push(frag.slice(start));
    return parts.map(s => s.trim()).filter(Boolean);
  }

  // Parse a single (already split + cleaned) fragment into one atom.
  function parseFragment(frag) {
    for (const { rx, build } of PATTERNS) {
      const m = frag.match(rx);
      if (m) return { ...build(m), raw: frag };
    }
    const same = sameSpecAtom(frag);
    if (same) return same;
    // Fall through to a feat-name check OR unparsed.
    // For now we emit 'feat' for any short capitalized phrase that
    // doesn't contain digits — the checker will look it up against
    // the character's actual feat list. If the lookup fails, the
    // checker downgrades to 'unparsed'.
    if (/^[A-Z][\w'’,\s\-()]+$/.test(frag) && !/\d/.test(frag)) {
      return { kind: 'feat', name: frag.trim(), raw: frag };
    }
    return { kind: 'unparsed', raw: frag };
  }

  // ---- Character-state snapshot --------------------------------------
  //
  // Reads the DOM + class-picker state into a single object that the
  // checker consumes. Called on each evaluation; cheap enough that we
  // don't bother memoizing.

  // Record a feat the character has, keeping BOTH the bare name and its
  // specialization. Storing only the stripped name means a prereq of
  // "Spell Focus (conjuration)" can never be checked — 51 feats in the DB
  // name a parenthesised Focus as a prerequisite, and every one of them
  // reported "?" because "Spell Focus (conjuration)" isn't a DB feat name.
  function recordFeat(s, text) {
    const line = String(text || '').trim();
    if (!line) return;
    const m = line.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
    const base = (m ? m[1] : line).trim();
    if (!base) return;
    s.featNames.add(base.toLowerCase());
    if (!s.featSpecs) s.featSpecs = new Map();
    const key = base.toLowerCase();
    if (!s.featSpecs.has(key)) s.featSpecs.set(key, new Set());
    if (m && m[2].trim()) {
      // "Weapon Focus (longsword)" — and a few rows carry a choice list.
      for (const spec of m[2].split(/\s*,\s*|\s+or\s+/i)) {
        const v = spec.trim().toLowerCase();
        if (v) s.featSpecs.get(key).add(v);
      }
    }
  }

  function snapshot() {
    const s = { abilities: {}, classes: [], featNames: new Set(),
                featSpecs: new Map(),
                skillRanks: new Map(), bab: 0, alignment: '',
                casterLevels: { arcane: 0, divine: 0, psionic: 0, any: 0 } };
    // Abilities: use the displayed totals (`#str-total` etc.) since
    // those include racial / template / item bonuses. The total is
    // what the prereq actually cares about.
    for (const ab of ABILITIES) {
      const tot = document.getElementById(`${ab.toLowerCase()}-total`);
      s.abilities[ab] = tot ? parseInt(tot.textContent, 10) || 0 : 0;
    }
    // BAB: take the first BAB-iterative value as the base attack
    // bonus (the sheet renders BAB-1 / -6 / -11 / -16 for iteratives;
    // BAB-1 IS the base bonus).
    const babEl = document.getElementById('bab-1');
    s.bab = babEl ? parseInt(babEl.value, 10) || 0 : 0;
    // Classes: prefer ClassPicker's classes at their class levels (getClasses: one row
    // per class, both gestalt sides, a class held on both counted once with its levels
    // added — Wizard at 1-3 on Side A and 4-6 on Side B meets "wizard level 6th", report
    // rmwsaye6v-il8h). getState is Side A's entries only, the fallback for an older
    // ClassPicker. Then the free-text #char-class textarea if no classes are picked.
    if (window.ClassPicker && typeof ClassPicker.getClasses === 'function') {
      for (const e of ClassPicker.getClasses()) {
        s.classes.push({ name: e.className, level: e.level });
      }
    } else if (window.ClassPicker && typeof ClassPicker.getState === 'function') {
      for (const e of ClassPicker.getState()) {
        s.classes.push({ name: e.className, level: e.level });
      }
    }
    if (!s.classes.length) {
      const txt = document.getElementById('char-class')?.value || '';
      // "Fighter 5 / Wizard 3" → [{Fighter,5},{Wizard,3}]
      for (const part of txt.split(/\s*\/\s*/)) {
        const m = part.match(/^(.+?)\s+(\d+)\s*$/);
        if (m) s.classes.push({ name: m[1].trim(), level: parseInt(m[2], 10) });
      }
    }
    // Caster levels: walk each spellcasting panel's caster-level
    // input; flavor (arcane / divine / psionic) is best-effort from
    // the notes string (or DB class metadata if available).
    for (const panel of document.querySelectorAll('[data-caster-type="spellcasting"]')) {
      // A dormant class's tab is kept but casts nothing (class-picker's syncDormantMarks).
      if (panel.classList.contains('caster-dormant')) continue;
      const lvl = parseInt(panel.querySelector('.sc-caster-level')?.value, 10) || 0;
      if (!lvl) continue;
      const notes = (panel.querySelector('.caster-notes')?.value || '').toLowerCase();
      // Crude flavor inference from the panel's notes. Picks the
      // best-known match; if ambiguous (e.g. Sha'ir has both), counts
      // toward both flavors.
      const flavors = new Set();
      if (/cleric|paladin|druid|ranger|favored\s+soul|spirit\s+shaman|healer|shugenja|sha'?ir|urban\s+druid/.test(notes)) flavors.add('divine');
      if (/wizard|sorcerer|bard|warmage|beguiler|dread\s+necromancer|hexblade|duskblade|spellthief|sha'?ir|jester/.test(notes)) flavors.add('arcane');
      if (!flavors.size) { flavors.add('arcane'); flavors.add('divine'); }
      for (const f of flavors) s.casterLevels[f] = Math.max(s.casterLevels[f], lvl);
      s.casterLevels.any = Math.max(s.casterLevels.any, lvl);
    }
    for (const panel of document.querySelectorAll('[data-caster-type="psionics"]')) {
      if (panel.classList.contains('caster-dormant')) continue;   // as above
      const lvl = parseInt(panel.querySelector('.psi-manifester-level')?.value, 10) || 0;
      if (!lvl) continue;
      s.casterLevels.psionic = Math.max(s.casterLevels.psionic, lvl);
      s.casterLevels.any = Math.max(s.casterLevels.any, lvl);
    }
    // Feats taken: each .feat-entry textarea's first line, stripped
    // of trailing parentheticals ("Power Attack (Str 13)" → "Power
    // Attack").
    for (const el of document.querySelectorAll('#feats-container .feat-entry')) {
      const raw = (el.value || '').trim();
      if (!raw) continue;
      const firstLine = raw.split(/\r?\n/)[0].trim();
      recordFeat(s, firstLine);
    }
    // Skill ranks: every .skill-row's name + ranks input.
    for (const inp of document.querySelectorAll('.skill-ranks')) {
      const ranks = parseFloat(inp.value) || 0;
      if (ranks <= 0) continue;
      const row = inp.closest('tr');
      const name = row?.querySelector('.skill-name')?.textContent?.trim();
      if (name) s.skillRanks.set(name.toLowerCase(), ranks);
    }
    // Alignment.
    s.alignment = (document.getElementById('char-alignment')?.value || '').toLowerCase();
    // Patron deity — the deity picker's box.
    s.deity = document.getElementById('char-deity')?.value || '';
    // Character level — what "Character level 6th" prereqs mean. Prefer
    // ClassPicker's own total (it counts racial HD and takes the MAX of
    // the two sides under gestalt rather than summing them); fall back to
    // the #char-level box, then to summing whatever classes we found.
    if (window.ClassPicker && typeof ClassPicker.totalCharacterLevel === 'function') {
      s.characterLevel = ClassPicker.totalCharacterLevel();
    }
    if (!s.characterLevel) {
      s.characterLevel =
        parseInt(document.getElementById('char-level')?.value, 10) ||
        s.classes.reduce((n, c) => n + (c.level || 0), 0);
    }
    return s;
  }

  // ---- Checker -------------------------------------------------------
  //
  // Given parsed atoms + a snapshot, returns
  //   { atoms: [{ ...atom, status: 'satisfied'|'unmet'|'unknown', detail }] }
  // The UI maps statuses to ✓/✗/? markers.

  // Is `name` a real class or PrC in the DB? Backs the classLevel
  // safety net above. Built once, lazily; returns true when the DB
  // isn't available so a DB-less sheet keeps its old behavior instead
  // of turning every class prereq into a "?".
  let _classNameSet = null;
  function isKnownClassName(name) {
    if (!(window.DB && DB.isLoaded())) return true;
    if (!_classNameSet) {
      _classNameSet = new Set(
        (DB.query("SELECT DISTINCT LOWER(name) AS n FROM entry " +
                  "WHERE type IN ('class','prc')") || [])
          .map(r => r.n));
    }
    return _classNameSet.has(String(name).toLowerCase());
  }

  // A prereq that must share the evaluated row's specialization: Greater
  // Weapon Focus (longsword) needs Weapon Focus (longsword), not Weapon Focus
  // (dagger). `state.rowSpec` is the row's own parenthetical, lower-cased;
  // without one the sheet cannot know which choice to match, so it says so
  // rather than guessing in either direction.
  function checkSameSpec(featName, state) {
    const base = featName.toLowerCase();
    const has = state.featNames.has(base);
    const held = (state.featSpecs && state.featSpecs.get(base)) || new Set();
    const list = held.size ? ` (${[...held].join(', ')})` : '';
    if (!has) {
      // "Weapon Proficiency (crossbow type chosen)" names no real feat (it is
      // Simple / Martial / Exotic …), so not holding it proves nothing.
      if (window.DB && DB.isLoaded() && !isKnownFeatName(featName)) {
        return { status: 'unknown', detail: 'not a known feat name' };
      }
      return { status: 'unmet', detail: `${featName} not taken` };
    }
    const spec = state.rowSpec;
    if (!spec) {
      return { status: 'unknown',
               detail: `have ${featName}${list} — name the choice on this row to check it matches` };
    }
    if (held.has(spec)) return { status: 'satisfied', detail: `taken (${spec})` };
    if (held.size) {
      return { status: 'unmet', detail: `have ${featName}${list}, not ${spec}` };
    }
    return { status: 'unknown', detail: `have ${featName}, no specialization chosen` };
  }

  function check(atoms, state) {
    state = state || snapshot();
    const out = [];
    for (const a of atoms) {
      out.push({ ...a, ...checkOne(a, state) });
    }
    return { atoms: out };
  }

  function checkOne(a, state) {
    switch (a.kind) {
      case 'ability': {
        const have = state.abilities[a.ability] || 0;
        return {
          status: have >= a.value ? 'satisfied' : 'unmet',
          detail: `have ${have}`,
        };
      }
      case 'bab': {
        return {
          status: state.bab >= a.value ? 'satisfied' : 'unmet',
          detail: `have +${state.bab}`,
        };
      }
      case 'casterLevel': {
        const have = state.casterLevels[a.flavor] || 0;
        return {
          status: have >= a.level ? 'satisfied' : 'unmet',
          detail: `have ${a.flavor} CL ${have}`,
        };
      }
      case 'castSpells': {
        // Heuristic: a character can cast Nth-level spells if any
        // spellcasting panel of the right flavor has caster level
        // sufficient (rough: CL N requires CL >= 2N-1 for fullcasters
        // — close enough for v1, false-negatives possible for half-
        // casters; tolerable since this is warn-only).
        const cl = state.casterLevels[a.flavor === 'any' ? 'any' : a.flavor] || 0;
        const need = Math.max(1, 2 * a.level - 1);
        return {
          status: cl >= need ? 'satisfied' : (cl > 0 ? 'unknown' : 'unmet'),
          detail: cl > 0 ? `have CL ${cl}` : 'no caster level',
        };
      }
      case 'characterLevel': {
        const have = state.characterLevel || 0;
        return {
          status: have >= a.level ? 'satisfied' : 'unmet',
          detail: `have character level ${have}`,
        };
      }
      case 'classLevel': {
        const want = a.className.toLowerCase();
        const hit = state.classes.find(c => c.name.toLowerCase() === want);
        const have = hit ? hit.level : 0;
        if (have >= a.level) return { status: 'satisfied', detail: `have L${have}` };
        // Safety net for parser overreach. The generic "<Name> level N"
        // pattern is greedy enough to swallow fragments that were never
        // class levels at all — "Fly speed 90", "Leadership score 25",
        // "essentia pool 2", "Meldshaper level 9th". Reporting those as
        // ✗ "no levels in Fly speed" is confidently wrong; if the DB has
        // never heard of the name as a class, degrade to "?" instead.
        // (DB-less mode keeps the old behavior — nothing to check against.)
        if (have === 0 && !isKnownClassName(a.className)) {
          return {
            status: 'unknown',
            detail: `"${a.className}" isn't a tracked class — check manually`,
          };
        }
        return {
          status: 'unmet',
          detail: have ? `have L${have}` : `no levels in ${a.className}`,
        };
      }
      case 'anyOf': {
        // "Spell Focus (evocation) or evoker level 1st" — one requirement
        // met by either branch. Satisfied if any option is; unmet only if
        // every option is definitively unmet.
        const results = a.options.map(o => checkOne(o, state));
        const hit = results.find(r => r.status === 'satisfied');
        if (hit) return { status: 'satisfied', detail: hit.detail };
        if (results.every(r => r.status === 'unmet')) {
          return {
            status: 'unmet',
            detail: results.map(r => r.detail).join(' / '),
          };
        }
        return {
          status: 'unknown',
          detail: results.map(r => r.detail).join(' / '),
        };
      }
      case 'skill': {
        const want = a.skill.toLowerCase();
        const have = state.skillRanks.get(want) || 0;
        return {
          status: have >= a.ranks ? 'satisfied' : 'unmet',
          detail: `have ${have} rank${have === 1 ? '' : 's'}`,
        };
      }
      case 'feat': {
        if (a.sameSpec) return checkSameSpec(a.name, state);
        // A parenthesised prereq names a SPECIALIZATION, and having the feat
        // in another specialization doesn't satisfy it — Spell Focus
        // (evocation) is not Spell Focus (conjuration). The books also write
        // choice lists ("Weapon Focus (warhammer or light hammer)"), where
        // any one of them counts.
        const paren = a.name.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
        if (paren && state.featSpecs) {
          const base = paren[1].trim().toLowerCase();
          const wanted = paren[2].split(/\s*,\s*|\s+or\s+/i)
            .map(x => x.trim().toLowerCase()).filter(Boolean);
          const held = state.featSpecs.get(base);
          if (held) {
            if (wanted.some(w => held.has(w))) {
              return { status: 'satisfied', detail: 'taken' };
            }
            if (held.size) {
              return { status: 'unmet',
                       detail: `have ${paren[1].trim()} (${[...held].join(', ')})` };
            }
            return { status: 'unmet',
                     detail: `have ${paren[1].trim()}, no specialization chosen` };
          }
          // Doesn't have the base feat at all — say so against the base name,
          // which IS a real DB feat, rather than "not a known feat name".
          return { status: 'unmet', detail: `${paren[1].trim()} not taken` };
        }
        const want = a.name.toLowerCase();
        const have = state.featNames.has(want);
        // The higher tier of a specialized feat applies to a choice you
        // already made with the lower one. The PHB writes Greater Spell
        // Focus's prereq as plain "Spell Focus" and puts the school in the
        // Benefit ("a school of magic to which you already have applied the
        // Spell Focus feat"), so a Greater/Epic row with a specialization
        // checks the same specialization. Only that tier family: "Improved
        // X" is not reliably the same choice.
        if (have && state.rowSpec && state.rowFeat) {
          const rowFeat = state.rowFeat.toLowerCase();
          const tier = rowFeat === `greater ${want}` || rowFeat === `epic ${want}` ||
                       rowFeat === `${want}, greater`;
          const held = state.featSpecs && state.featSpecs.get(want);
          if (tier && held && held.size) return checkSameSpec(a.name, state);
        }
        // If the "feat" name isn't in the character's list AND isn't
        // a known feat in the DB at all, downgrade to 'unknown' so we
        // don't false-fail on free-text class-feature requirements
        // like "skirmish or sneak attack ability".
        if (have) return { status: 'satisfied', detail: 'taken' };
        if (window.DB && DB.isLoaded() && !isKnownFeatName(a.name)) {
          return { status: 'unknown', detail: 'not a known feat name' };
        }
        return { status: 'unmet', detail: 'not taken' };
      }
      case 'deity': {
        // Against the Character tab's Deity box, which the deity picker
        // fills. Accent- and case-blind ("Selune" is Selûne), and a typed
        // "Shar (Mistress of the Night)" still counts as Shar. An empty box
        // is "?", not ✗ — plenty of sheets never fill it in.
        const have = String(state.deity || '').trim();
        if (!have) return { status: 'unknown', detail: 'no deity set on the Character tab' };
        if (!a.names.length) return { status: 'satisfied', detail: `patron deity ${have}` };
        const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '')
          .toLowerCase().replace(/[’']/g, "'").trim();
        const h = norm(have);
        const ok = a.names.some(n => {
          const w = norm(n);
          return h === w || h.startsWith(w + ' (') || h.startsWith(w + ',');
        });
        return { status: ok ? 'satisfied' : 'unmet', detail: `have ${have}` };
      }
      case 'alignment': {
        const have = state.alignment;
        if (!have) return { status: 'unknown', detail: 'no alignment set' };
        const ok = a.parts.every(p => have.includes(p));
        return {
          status: ok ? 'satisfied' : 'unmet',
          detail: `have ${have}`,
        };
      }
      case 'weaponProficiency': {
        // "Proficiency with weapon" — generic prereq on Weapon Focus
        // and kin. Strictly correct evaluation requires knowing the
        // chosen weapon (Weapon Focus is parameterized: e.g. "Weapon
        // Focus (Longsword)") AND whether the character is proficient
        // with THAT specific weapon. We don't track weapon proficiency
        // per-weapon on the sheet today — we'd need DB class
        // metadata (currently null on core classes) or a sheet-side
        // proficiencies field. As a pragmatic heuristic, if the
        // character has any class in MARTIAL_PROFICIENT_CLASSES, mark
        // satisfied with a "covered by ..." detail; otherwise leave
        // 'unknown' so the user sees the `?` and verifies manually.
        const broadlyProf = state.classes
          .find(c => MARTIAL_PROFICIENT_CLASSES.has(c.name));
        if (broadlyProf) {
          return {
            status: 'satisfied',
            detail: `${broadlyProf.name} grants martial proficiency`,
          };
        }
        return {
          status: 'unknown',
          detail: 'depends on the specific weapon chosen',
        };
      }
      case 'unparsed':
        return { status: 'unknown', detail: 'unparsed' };
      default:
        return { status: 'unknown', detail: '' };
    }
  }

  // ---- Rendering helpers --------------------------------------------
  //
  // Produces an HTML fragment with each atom inline. ✓ green, ✗ red,
  // ? amber. Used by both feat-picker.js (info panel) and feats.js
  // (per-row indicator).

  const STATUS_SYM = { satisfied: '✓', unmet: '✗', unknown: '?' };
  const STATUS_CLS = { satisfied: 'fp-ok', unmet: 'fp-bad', unknown: 'fp-unk' };

  function renderAtoms(atoms) {
    if (!atoms.length) {
      return '<span class="fp-none">no prereqs</span>';
    }
    const parts = atoms.map(a => {
      const sym = STATUS_SYM[a.status] || '?';
      const cls = STATUS_CLS[a.status] || 'fp-unk';
      const title = a.detail ? ` title="${escapeAttr(a.detail)}"` : '';
      return `<span class="fp-atom ${cls}"${title}>` +
             `${sym} ${escapeHtml(a.raw)}</span>`;
    });
    return parts.join(' ');
  }

  // Worst-status summary indicator (for compact row badges).
  function summary(atoms) {
    if (!atoms.length) return { status: 'satisfied', label: '—' };
    let worst = 'satisfied';
    for (const a of atoms) {
      if (a.status === 'unmet') return { status: 'unmet', label: '✗' };
      if (a.status === 'unknown' && worst === 'satisfied') worst = 'unknown';
    }
    return {
      status: worst,
      label: worst === 'satisfied' ? '✓' : '?',
    };
  }

  // Convenience: parse + check + render in one shot, given a prereq
  // string. Returns { html, summary }.
  //
  // `ctx` names the feat being checked — `{ feat, spec }`, as resolveFeat
  // returns them — so a same-specialization prereq can be checked against
  // THIS row's choice. Omitted, those prereqs report "?" honestly.
  function withRow(state, ctx) {
    if (!ctx) return state;
    return { ...state, rowFeat: ctx.feat || null, rowSpec: ctx.spec || null };
  }
  function evaluate(prereqText, state, ctx) {
    const atoms = parse(prereqText);
    const checked = check(atoms, withRow(state || snapshot(), ctx)).atoms;
    return { html: renderAtoms(checked), summary: summary(checked), atoms: checked };
  }

  // The printing of a feat the sheet checks prereqs against, for a row's
  // first line ("Greater Spell Focus (Necromancy)"). ONE resolver for the
  // row badge, its breakdown, the Build Timeline audit and the ⓘ panel —
  // they used to run their own `LIMIT 1` queries, two with no ORDER BY at
  // all, so the badge checked ELH's 3.0 wording ("Spell Focus in the school
  // selected" → "?") while the ⓘ showed the PHB's (report rmvtr04s9-76bx),
  // and the audit, querying the whole line, matched nothing and silently
  // skipped every specialized feat. Order is the sheet-wide source-recency
  // rule: 3.5 before 3.0, then the newest book.
  //   → { name, prereq, feat, spec } | null
  //
  // CACHED (2026-12-01, Ryan: "loading Quall takes 10-15 s"). The answer
  // depends only on the DB, which never changes while the page is open, and
  // not on the book filter; but the audit asks it for every feat on every
  // recalc, and the planner reads the type index here (every feat, per
  // call), so a Quall load spent ~2 s in these queries alone. Keyed by the
  // line folded the way COLLATE NOCASE folds (ASCII only); a copy goes out so
  // no caller can change the cached answer.
  const _resolveFeatCache = new Map();
  const nocase = (s) => String(s).replace(/[A-Z]/g, c => c.toLowerCase());
  function resolveFeat(featLine) {
    if (!(window.DB && DB.isLoaded())) return null;
    const line = String(featLine || '').split(/\r?\n/)[0].trim();
    if (!line) return null;
    const key = nocase(line);
    if (!_resolveFeatCache.has(key)) _resolveFeatCache.set(key, resolveFeatUncached(line));
    const hit = _resolveFeatCache.get(key);
    return hit ? Object.assign({}, hit) : null;
  }
  function resolveFeatUncached(line) {
    const m = line.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
    const tries = m && m[1].trim() ? [[line, null], [m[1].trim(), m[2].trim().toLowerCase()]]
                                   : [[line, null]];
    for (const [name, spec] of tries) {
      const row = DB.queryOne(
        "SELECT e.name AS name, json_extract(e.data, '$.prerequisites') AS p " +
        "FROM entry e LEFT JOIN book b ON b.name = e.source " +
        "WHERE e.type = 'feat' AND e.name = ? COLLATE NOCASE " +
        "ORDER BY CASE e.version WHEN '3.5' THEN 0 ELSE 1 END, " +
        "  b.publication_date DESC LIMIT 1", [name]);
      if (row) return { name: row.name, prereq: row.p, feat: row.name, spec: spec || null };
    }
    return null;
  }

  // "Is this a feat the DB has at all?" — the same question two checks asked
  // with a query each, per prereq atom, per evaluation. One set, built once.
  let _featNameSet = null;
  function isKnownFeatName(name) {
    if (!_featNameSet) {
      _featNameSet = new Set((DB.query(
        "SELECT DISTINCT name AS n FROM entry WHERE type='feat'") || []).map(r => nocase(r.n)));
    }
    return _featNameSet.has(nocase(name));
  }

  // ---- Phase B: history-aware snapshot ------------------------------
  //
  // `snapshotAtLevel(level, opts)` returns the same shape as
  // `snapshot()` but rewound to the character's state AT the moment a
  // level-N feat is being picked. Two PHB rules decide what that is, both
  // read in the corpus (players_handbook_premium_edition.txt):
  //   - Level Advancement (pp.58-59, L6997-7076) orders a new level: 1 class,
  //     2 base attack, 3 saves, 4 ABILITY SCORE, 5 hit points, 6 SKILL
  //     POINTS, 7 FEATS. The boost and the ranks come before the feat.
  //   - Prerequisites (p.87, L10704-10712): "A character can gain a feat at
  //     the same level at which he or she gains the prerequisite", with
  //     Krusk buying his first Ride rank at 3rd level and taking Mounted
  //     Combat at the same time.
  // So everything gained AT level N counts, including the level's other
  // feats (Spell Focus and Greater Spell Focus on one level, report
  // rmwq08z66-glzd), but never the feat being checked. Until 2026-11-21
  // this said "feats → ability boost" and left out the level's own ranks,
  // boost and feats, so a legal build drew errors. Concretely:
  //   - classes: cumulative through level (inclusive)
  //   - featNames: cumulative through level, minus ONE copy of
  //     opts.excludeFeat at level N (the feat under check)
  //   - skillRanks: cumulative through level (inclusive)
  //   - abilities: current totals minus boosts at levels ABOVE N. Doesn't
  //     account for unrelated mid-build ability shifts (item swaps,
  //     re-rolls) since history doesn't track those — but the
  //     boost case is the common one.
  //   - bab: the cumulative classes through class-picker's own totals.
  //   - casterLevels: derived from the cumulative classes.
  //   - alignment: not tracked per-level; uses current.
  //
  // `opts` shape:
  //   { history: [...] | undefined,    // CharacterHistory.get() result
  //     currentAbilities: {STR:.., ..}, // defaults to live #*-total
  //     currentAlignment: 'lawful good',
  //     excludeFeat: 'Greater Spell Focus (Evocation)' } // the feat checked
  //
  // Falls back to the live `snapshot()` when `history` is empty (so
  // callers don't have to guard).

  // Cache class metadata lookups (bab_progression, flavor) by name
  // so per-level evaluation doesn't re-query for every feat.
  const _classMetaCache = new Map();
  function getClassMetadata(className) {
    // A custom class (custom-class.js) is not the DB's class of its name, even if
    // the DB has since gained one: no casting flavor, and replayEntry reads its BAB
    // off its own row. Asked before the cache, which a later switch to the DB's
    // class must not find holding this answer.
    if (window.ClassPicker && typeof window.ClassPicker.isCustomClass === 'function'
        && window.ClassPicker.isCustomClass(className)) {
      return { id: null, bab: null, flavor: null };
    }
    if (_classMetaCache.has(className)) return _classMetaCache.get(className);
    let meta = { id: null, bab: null, flavor: null };
    if (window.DB && DB.isLoaded()) {
      const r = DB.queryOne(
        "SELECT id, json_extract(data, '$.bab_progression')       AS bab, " +
        "       json_extract(data, '$.spellcasting.class_type')   AS flavor " +
        "FROM entry WHERE type IN ('class','prc') " +
        "AND name = ? COLLATE NOCASE LIMIT 1", [className]);
      if (r) {
        meta.id = r.id || null;
        meta.bab = r.bab || null;
        // class_type can be 'arcane' / 'divine' / 'psionic' OR an
        // array (Sha'ir is ['arcane','divine']). Normalize to a flat
        // list of strings.
        const f = r.flavor;
        if (f) {
          try {
            const parsed = (typeof f === 'string' && f.startsWith('['))
              ? JSON.parse(f) : f;
            meta.flavor = Array.isArray(parsed) ? parsed : [String(parsed)];
          } catch (e) {
            meta.flavor = [String(f)];
          }
        }
      }
    }
    _classMetaCache.set(className, meta);
    return meta;
  }

  // A replayed class as class-picker's math wants it. The row on the sheet comes
  // first: history stores only a name, and Lillend is two different tables, while a
  // racial Hit Dice row has no DB class to look up at all. A class no longer on the
  // sheet falls back to the DB by name.
  function replayEntry(name, level) {
    const k = String(name).toLowerCase();
    const live = ClassPicker.getState().concat(ClassPicker.getStateB())
      .find(e => String(e.className).toLowerCase() === k);
    if (live) return Object.assign({}, live, { level });
    const meta = getClassMetadata(name);
    return { className: name, classId: meta.id, level, prog: { bab: meta.bab } };
  }

  // The label formula, for when class-picker is not loaded (the Node tests).
  // Mirrors the canonical SRD progressions: full (1×), three-quarters (×0.75),
  // half (×0.5).
  function babAtLevel(prog, lvl) {
    if (lvl <= 0) return 0;
    const p = String(prog || '').toLowerCase();
    if (p.startsWith('good') || p === 'full' || p === 'high') return lvl;
    if (p.startsWith('ave') || p.startsWith('avg') || p.startsWith('mid') ||
        p === 'three-quarters' || p === '3/4') {
      return Math.floor(lvl * 3 / 4);
    }
    if (p.startsWith('poor') || p === 'half' || p === '1/2') {
      return Math.floor(lvl / 2);
    }
    return 0;
  }

  function snapshotAtLevel(level, opts) {
    opts = opts || {};
    const hist = Array.isArray(opts.history) ? opts.history : [];
    if (!hist.length) {
      // No history → fall back to present-tense (Phase A behavior).
      return snapshot();
    }

    // Current totals as the baseline for ability rewind.
    const currentAbilities = opts.currentAbilities || (() => {
      const out = {};
      for (const ab of ABILITIES) {
        const tot = document.getElementById(`${ab.toLowerCase()}-total`);
        out[ab] = tot ? parseInt(tot.textContent, 10) || 0 : 0;
      }
      return out;
    })();

    // Classes: cumulative through `level` (inclusive). Gestalt records two
    // classes per level (class_taken + class_taken_b). A class on both sides is
    // ONE class and its levels add: "Each time he gains a new level, he chooses
    // two classes" (UA, gestalt), so Wizard at 1-3 on Side A and at 4-6 on Side B
    // is a 6th-level wizard by 6th level (report rmwsaye6v-il8h; this used to
    // take the higher side, which read that wizard as 3rd). The same as the live
    // sheet's class level (ClassPicker.getClasses). BAB is the gestalt synthesis
    // below, never a sum.
    const countSide = (field) => {
      const m = new Map();  // className → count
      for (const e of hist) {
        if (e.level > level) continue;
        const c = e[field];
        if (c) m.set(c, (m.get(c) || 0) + 1);
      }
      return m;
    };
    const clA = countSide('class_taken');
    const clB = countSide('class_taken_b');  // empty for non-gestalt histories
    const classLevels = new Map(clA);
    for (const [name, n] of clB) {
      classLevels.set(name, (classLevels.get(name) || 0) + n);
    }
    const classes = [...classLevels].map(([name, lvl]) => ({ name, level: lvl }));

    // Feats: through level N, the level's own included (PHB p.87), less one
    // copy of the feat under check — a feat never satisfies itself.
    // Same shape as the live snapshot, so the spec-aware feat check works
    // when replaying history too (recordFeat fills featNames + featSpecs).
    const histFeats = { featNames: new Set(), featSpecs: new Map() };
    const exclude = (opts.excludeFeat != null)
      ? String(opts.excludeFeat).trim().toLowerCase() : null;
    let excluded = false;
    for (const e of hist) {
      if (e.level > level) continue;
      for (const fn of (e.feats_taken || [])) {
        if (e.level === level && exclude != null && !excluded
            && String(fn).trim().toLowerCase() === exclude) {
          excluded = true;
          continue;
        }
        recordFeat(histFeats, fn);
      }
    }
    const featNames = histFeats.featNames;
    const featSpecs = histFeats.featSpecs;

    // Skill ranks: through level N. Skill points are step 6 of a new level
    // and feats step 7 (PHB pp.58-59).
    const skillRanks = new Map();
    for (const e of hist) {
      if (e.level > level) continue;
      for (const [name, ranks] of Object.entries(e.skills_purchased || {})) {
        const key = name.toLowerCase();
        skillRanks.set(key, (skillRanks.get(key) || 0) + (parseFloat(ranks) || 0));
      }
    }

    // Abilities: subtract only the boosts from levels ABOVE N. The level's
    // own boost is step 4, before its feats (step 7).
    const abilities = { ...currentAbilities };
    for (const e of hist) {
      if (e.level <= level) continue;
      const boost = e.ability_boost;
      if (boost && typeof abilities[boost] === 'number') {
        abilities[boost] = abilities[boost] - 1;
      }
    }

    // Caster levels: a class's caster level is its class level, its levels on
    // both sides together, so the combined `classes` set is correct here.
    const casterLevels = { arcane: 0, divine: 0, psionic: 0, any: 0 };
    for (const { name, level: lvl } of classes) {
      const meta = getClassMetadata(name);
      if (meta.flavor && meta.flavor.length) {
        for (const f of meta.flavor) {
          const key = f === 'manifesting' ? 'psionic' : f;
          if (casterLevels[key] != null) {
            casterLevels[key] = Math.max(casterLevels[key], lvl);
            casterLevels.any = Math.max(casterLevels.any, lvl);
          }
        }
      }
    }
    // BAB comes from the same math as the sheet's own field: pooled levels, monster
    // classes by Hit Dice, gestalt per level. This used to be a private per-class
    // sum, so the replay disagreed with the sheet (Rogue 3 / Cleric 5 is +6 on the
    // sheet and was +5 here), and the audit reported a prerequisite as unmet at the
    // time on a character whose number was right.
    let bab = 0;
    let characterLevel = level;
    if (typeof ClassPicker !== 'undefined' && ClassPicker.aggregateTotals) {
      const side = (m) => [...m].map(([name, lvl]) => replayEntry(name, lvl));
      bab = clB.size
        ? ClassPicker.gestaltTotals(side(clA), side(clB)).bab
        : ClassPicker.aggregateTotals(side(clA)).bab;
      // A level with no Hit Die is not a character level, same as the live snapshot.
      characterLevel = Math.max(0, level - ClassPicker.levelsWithoutHitDice(side(clA), side(clB)));
    } else {
      const sum = (m) => [...m].reduce(
        (b, [name, lvl]) => b + babAtLevel(getClassMetadata(name).bab, lvl), 0);
      bab = clB.size ? Math.max(sum(clA), sum(clB)) : sum(clA);
    }

    return {
      abilities, classes, featNames, featSpecs, skillRanks, bab,
      alignment: (opts.currentAlignment ||
        (document.getElementById('char-alignment')?.value || '').toLowerCase()),
      // Like alignment, not tracked per level — the current patron.
      deity: (opts.currentDeity ?? document.getElementById('char-deity')?.value) || '',
      casterLevels,
      characterLevel,
    };
  }

  // Convenience: parse + history-aware snapshot + check + render.
  // Mirrors `evaluate()` but pinned to the level the feat was taken.
  function evaluateAtLevel(prereqText, level, opts) {
    const atoms = parse(prereqText);
    const state = withRow(snapshotAtLevel(level, opts), opts && opts.row);
    const checked = check(atoms, state).atoms;
    return {
      html: renderAtoms(checked),
      summary: summary(checked),
      atoms: checked,
      state,
    };
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function escapeAttr(s) { return escapeHtml(s); }

  return {
    parse, check, snapshot, renderAtoms, summary, evaluate, resolveFeat,
    // Exposed so the test suite can build a state the same way the sheet does.
    recordFeat,
    // Phase B (history-aware):
    snapshotAtLevel, evaluateAtLevel,
  };
})();
