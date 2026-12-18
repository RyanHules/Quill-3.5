// D&D 3.5 Character Sheet - Main Application (coordinator)
// Delegates tab-specific logic to: character.js, skills.js, equipment.js,
// spells.js, feats.js, companion.js, class-features.js

(function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  // ============================================================
  // Auto-expanding textareas
  // ============================================================
  function autoExpand(el) {
    if (!el) return;
    // Measuring collapses the textarea to one row for an instant, and the page
    // shrinks with it. Near the bottom of a long tab the browser clamps the
    // scroll position to the shorter page; Chromium puts it back when the height
    // returns, Firefox keeps it and then scrolls the caret into view at the
    // bottom of the screen (report rmwvals5l-7nt5: "typing ... resets the
    // window view so that the cursor is at the bottom of the screen"; measured
    // 2026-11-26 on an 80-line special ability: page 3709 -> 2288 px, scrollY
    // 2809 -> 1388, mid-measure). The parent holds the space while it measures,
    // so the page never gets shorter than it is.
    const holder = el.parentElement;
    const heldMin = holder ? holder.style.minHeight : "";
    if (holder) holder.style.minHeight = holder.offsetHeight + "px";
    el.style.height = "auto";
    const h = el.scrollHeight;
    if (h > 0) el.style.height = h + "px";
    if (holder) holder.style.minHeight = heldMin;
    if (h > 0) return;
    // scrollHeight is 0 when the element is inside a hidden tab,
    // closed <details>, or otherwise not laid out yet. Retry after
    // the next paint — by then layout has settled. This is the
    // root-cause fix for the "multi-line textarea shows as 1 line
    // after load until I click it" bug: load happens before the
    // freshly-activated tab has laid out its contents.
    requestAnimationFrame(() => {
      const h2 = el.scrollHeight;
      if (h2 > 0) el.style.height = h2 + "px";
    });
  }

  document.addEventListener("input", (e) => {
    if (e.target.tagName === "TEXTAREA") autoExpand(e.target);
  });

  // <details> elements (Class Lookup, Build Timeline, etc.) lay out
  // their contents only when open — any textarea inside reports
  // scrollHeight=0 while closed. Re-expand on every open so notes
  // restored from a save don't show as single-line until clicked.
  document.addEventListener("toggle", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement) || t.tagName !== "DETAILS") return;
    if (!t.open) return;
    t.querySelectorAll("textarea").forEach(autoExpand);
  }, true);  // capture, since `toggle` doesn't bubble

  function autoExpandAll() {
    $$("textarea").forEach((ta) => autoExpand(ta));
  }

  // Expose for use by other modules (e.g., spells.js sub-tab switching)
  window.autoExpand = autoExpand;
  window.autoExpandAll = autoExpandAll;

  // ============================================================
  // Tab navigation
  // ============================================================
  $$(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".tab").forEach((t) => t.classList.remove("active"));
      $$(".tab-content").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      $(`#${btn.dataset.tab}`).classList.add("active");
      setTimeout(autoExpandAll, 10);
    });
  });

  // Inner tabs for non-spells tabs (if any)
  $$(".inner-tab[data-inner]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const parent = btn.closest(".tab-content");
      parent.querySelectorAll(".inner-tab").forEach((t) => t.classList.remove("active"));
      parent.querySelectorAll(".inner-tab-content").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      $(`#${btn.dataset.inner}`).classList.add("active");
      setTimeout(autoExpandAll, 10);
    });
  });

  // ============================================================
  // Get ability modifier (used by multiple modules)
  // ============================================================
  function getAbilityMod(ability, abilityBonuses) {
    const score = getAbilityScore(ability, abilityBonuses);
    return score == null ? 0 : DND35.abilityModifier(score);
  }

  // The SCORE getAbilityMod reads its modifier from (extracted 2026-12-08, the
  // modifier is unchanged). null for a nonability. `opts.includeTemp` (default
  // true) adds the #<ab>-temp field: "a temporary ADJUSTMENT to the score".
  //
  // The soulmeld cap reads it with includeTemp false and the no-Buff-Stack
  // bonuses (bonuses.soulmeldCapConScore below). Ryan, 2026-12-08: "no,
  // temporary effects shouldn't change it (though items giving a persistent
  // bonus should)". The temp field mixes buffs with ability damage, so typed
  // Con damage does not lower the cap either.
  function getAbilityScore(ability, abilityBonuses, opts) {
    const includeTemp = !opts || opts.includeTemp !== false;
    const ab = ability.toLowerCase();
    const base = $(`#${ab}-score`)?.value;
    const race = $(`#${ab}-race`)?.value;
    const tpl  = $(`#${ab}-template`)?.value;
    // NONABILITY (PHB): no score at all, which is NOT a score of 0. The
    // modifier is +0 and nothing adjusts it — "a creature with no
    // Constitution score" cannot have that score raised or lowered, so
    // racial / template / temp / item modifiers are inert rather than summed.
    //
    // ⚠ This is a CHECKBOX, not a dash typed into the score. It used to be
    // the latter, and that guard was DEAD CODE for its entire life: the score
    // fields are `<input type="number">`, and the HTML5 value-sanitization
    // algorithm discards any non-numeric assignment, so `el.value = "—"`
    // stores "". Verified in the browser 2026-09-01 — em dash, en dash and
    // hyphen all round-trip to "". Ryan reported the symptom ("it blanks on
    // reload"); the cause is that the field could never hold the value.
    //
    // The live consequence was not theoretical: Uta (no Con, template -2) was
    // computing a Con modifier of -6, and Kell (blank Con, +2) -4, both
    // feeding HP, Fort saves and Concentration. Blank base parsed as 0, then
    // the modifiers were added on top.
    if ($(`#${ab}-nonability`)?.checked) return null;
    // Legacy: a dash that reached the field before it was `type=number`
    // (or via an imported save). Kept so such a value still reads as a
    // nonability rather than silently becoming 0.
    if (base === "—" || base === "–" || base === "-") return null;
    let score = parseInt(base) || 0;
    score += parseInt(race) || 0;  // racial adjustment always applies
    score += parseInt(tpl)  || 0;  // template adjustment (Half-Dragon, etc.)
    if (abilityBonuses) score += abilityBonuses[ability] || 0;
    // Temp is a temporary ADJUSTMENT to the score (e.g. +4 Bull's Strength,
    // -2 ability damage), not a full alternate score — so it stacks like
    // every other modifier rather than replacing the base.
    if (includeTemp) score += parseInt($(`#${ab}-temp`)?.value) || 0;
    return score;
  }

  // ============================================================
  // Bonus layer — collects active bonuses from all sources
  // Returns { abilities: { STR: N, ... }, saves: { will: N, ... }, ac: N }
  // ============================================================
  function collectActiveBonuses() {
    // `abilities` is the merged active-bonus sum used for modifier math.
    // `bloodlineAbilities` mirrors only the bloodline portion so the
    // Character tab can show it in the Template / Bloodline column instead
    // of lumping it into the Item Bonus column.
    // saveTyped is a single TYPED list per save, collected from EVERY
    // programmatic source (class features, conditions, race, template) so the
    // saves recalc stacks the whole set at once (same-type don't stack;
    // bonuses + penalties resolved separately then added). Each entry is
    // {save?, amount, bonus_category}; `pushSave` routes one in.
    const bonuses = { abilities: {}, saveTyped: { fort: [], ref: [], will: [] },
                      ac: 0, bloodlineAbilities: {} };
    // The shared ability reader sees the layer only once it is final (set
    // below, after the bloodline block). Cleared first so nothing resolved
    // early in this pass can read the previous pass's (or the previous
    // character's) layer — save stability #9.
    if (typeof DND35 !== "undefined" && DND35.setActiveAbilityBonuses) DND35.setActiveAbilityBonuses({});
    const pushSave = (sb) => {
      if (sb && bonuses.saveTyped[sb.save]) bonuses.saveTyped[sb.save].push(sb);
    };
    // Ability-score bonuses are TYPED (report rmx5yyxyo-6e29): each source adds
    // rows here and every ability is stacked ONCE below, so Bull's Strength and
    // a belt of giant Strength (both enhancement) give +4, not +8 (PHB p.172).
    const abilityRows = [];
    const pushAbilities = (map, bonus_category, source) => {
      for (const [ab, val] of Object.entries(map || {})) {
        if (val) abilityRows.push({ ability: ab, amount: val, bonus_category, source });
      }
    };

    // Class features (rage, future: other toggles). A barbarian's rage is an
    // UNTYPED +4 Str / +4 Con (PHB: "a +4 bonus to Strength, a +4 bonus to
    // Constitution, and a +2 morale bonus on Will saves"); only the Will part
    // is morale, and that one arrives typed in saveBonuses.
    if (typeof ClassFeatures.getActiveBonuses === "function") {
      const cf = ClassFeatures.getActiveBonuses();
      pushAbilities(cf.abilities, "untyped", "Rage");
      (cf.saveBonuses || []).forEach(pushSave);
      bonuses.ac += cf.ac || 0;
    }

    // Equipment: worn item ability bonuses, one row per item, typed by the
    // item (enhancement for a belt or headband, inherent for a manual or tome:
    // equipment.js itemAbilityType).
    if (typeof Equipment.getActiveBonuses === "function") {
      const eq = Equipment.getActiveBonuses();
      if (Array.isArray(eq.abilityRows)) abilityRows.push(...eq.abilityRows);
      else pushAbilities(eq.abilities, "enhancement", "worn item");
    }

    // Inherent: the Character tab's Inherent column (report rmxoeykzi-avce,
    // 2026-12-18), typed inherent, so it meets a manual above and only the
    // better applies (Character.getInherentRows has the rule and the cap). Not
    // a buff row, so abilitiesNoBuffs (bonus spells, the soulmeld cap) keeps it.
    if (typeof Character !== "undefined" && typeof Character.getInherentRows === "function") {
      abilityRows.push(...Character.getInherentRows());
    }

    // Conditions: penalties from active conditions (Fatigued/Exhausted
    // hit Str/Dex; Blinded/Cowering/etc. hit AC; Shaken/etc. hit saves
    // and attack rolls; Sickened weapon damage). Attack and damage arrive
    // TYPED, for the per-attack calculators to stack row by row: a row's
    // Melee / Ranged decides whether Prone's melee-only -4 reaches it
    // (report rmwq0eoqi-ik8v). Skill penalties and speed still surface in
    // the Conditions summary only.
    bonuses.attackTyped = [];
    bonuses.damageTyped = [];
    if (typeof Conditions !== "undefined" &&
        typeof Conditions.getActiveBonuses === "function") {
      const cn = Conditions.getActiveBonuses();
      pushAbilities(cn.abilities, "untyped", "conditions");
      (cn.saveBonuses || []).forEach(pushSave);
      bonuses.attackTyped.push(...(cn.attackBonuses || []));
      bonuses.damageTyped.push(...(cn.damageBonuses || []));
      bonuses.ac += cn.ac || 0;
      // Carry-through flags for downstream consumers.
      if (cn.loseDexToAC) bonuses.loseDexToAC = true;
      if (cn.dexToZero)   bonuses.dexToZero = true;
      if (cn.strToZero)   bonuses.strToZero = true;
    }

    // Buff Stack (buffs.js): typed ability rows join the stack; attack and
    // damage rows join the conditions' lists, so a buff's morale bonus and
    // Shaken's morale penalty resolve in ONE stacking pass per attack row.
    // Enhancement rows go to each row's Enh term (the highest applies).
    bonuses.attackEnh = [];
    bonuses.damageEnh = [];
    bonuses.attackSituational = [];
    // Only the ability rows here: they FEED the layer. The buffs' attack and
    // damage rows are read below, once the layer is set, because a self-cast
    // buff's ability-linked row (Mystic Lash: Cha to damage) resolves through
    // the shared reader (round 7 review: it read the bare score in between).
    if (typeof Buffs !== "undefined" && Buffs.getActiveAbilityRows) {
      abilityRows.push(...Buffs.getActiveAbilityRows());
    }
    // One stackBonuses pass per ability. `abilitiesNoBuffs` is the same stack
    // without the Buff Stack's rows: bonus spells and bonus power points read
    // it, because a buffed ability raises save DCs but grants neither (PHB
    // eagle's splendor, XPH animal affinity). Bloodline bumps are untyped, so
    // they are added after.
    const stackAbility = (rows) => {
      const out = {}, why = {};
      for (const ab of DND35.abilities) {
        const st = DND35.stackBonuses(rows.filter((r) => r.ability === ab));
        if (st.total) out[ab] = st.total;
        if (st.applied.length || st.suppressed.length) why[ab] = st;
      }
      return [out, why];
    };
    [bonuses.abilities, bonuses.abilityStacks] = stackAbility(abilityRows);
    [bonuses.abilitiesNoBuffs] = stackAbility(abilityRows.filter((r) => r.origin !== "buff"));

    // Bloodline: permanent ability-score bumps from the active traits
    // of the selected UA bloodline + strength (e.g. Fireclaw CHA at L3,
    // DEX at L6, CON at L8). Derived live from the selection + current
    // character level — no persisted ability field to collide with the
    // Template-column writers.
    if (typeof Bloodline !== "undefined" &&
        typeof Bloodline.getActiveBonuses === "function") {
      const bl = Bloodline.getActiveBonuses();
      for (const [ab, val] of Object.entries(bl.abilities || {})) {
        bonuses.abilities[ab] = (bonuses.abilities[ab] || 0) + val;
        bonuses.abilitiesNoBuffs[ab] = (bonuses.abilitiesNoBuffs[ab] || 0) + val;
        bonuses.bloodlineAbilities[ab] =
          (bonuses.bloodlineAbilities[ab] || 0) + val;
      }
    }

    // The ability layer is final here. Hand it to the shared reader BEFORE the
    // save / AC / initiative / skill collectors below resolve ability-linked
    // rows, so Divine Grace and its kin read the same modifier the Character
    // tab shows (report rmx5za1qi-jjbx: a +6 Cha item left Divine Grace at +5).
    if (typeof DND35 !== "undefined" && DND35.setActiveAbilityBonuses) DND35.setActiveAbilityBonuses(bonuses.abilities);

    // The Buff Stack's attack and damage rows, now that the layer is final.
    if (typeof Buffs !== "undefined" && Buffs.getActiveAttackDamage) {
      const bd = Buffs.getActiveAttackDamage();
      bonuses.attackTyped.push(...bd.attack);
      bonuses.damageTyped.push(...bd.damage);
      bonuses.attackEnh = bd.attackEnh;
      bonuses.damageEnh = bd.damageEnh;
      bonuses.attackSituational = bd.situational;
    }

    // Class features granting an ability bonus to TOUCH AC only (Wilder's
    // Elude Touch). Kept as specs rather than a number because the ability
    // modifier has to be read AFTER all ability bonuses resolve, and because
    // the RAW cap ("touch AC can never exceed normal AC") can only be applied
    // once Character.recalc knows the full AC total.
    bonuses.touchACFeatures =
      (typeof ClassPicker !== "undefined" && ClassPicker.getTouchACFeatures)
        ? ClassPicker.getTouchACFeatures() : [];

    // Race + template SAVE bonuses (structured `bonuses`, bonus_type=save).
    // Unconditional ones are kept as a TYPED list per save (saveTyped) so the
    // saves recalc can stack them across sources (cross-source stacking for
    // the racial side; the still-untyped class/condition/manual contributions
    // are added on top until they're typed too). Conditional ones go to the
    // saving-throws section list, tagged per save.
    bonuses.saveSituational = [];
    for (const src of [
      (typeof RacePicker !== "undefined" && RacePicker.getActiveSaveBonuses) ? RacePicker.getActiveSaveBonuses() : null,
      (typeof TemplatePicker !== "undefined" && TemplatePicker.getActiveSaveBonuses) ? TemplatePicker.getActiveSaveBonuses() : null,
      (typeof ClassPicker !== "undefined" && ClassPicker.getActiveSaveBonuses) ? ClassPicker.getActiveSaveBonuses() : null,
      (typeof Feats !== "undefined" && Feats.getActiveSaveBonuses) ? Feats.getActiveSaveBonuses() : null,
      (typeof TraitPicker !== "undefined" && TraitPicker.getActiveSaveBonuses) ? TraitPicker.getActiveSaveBonuses() : null,
      // Worn magic items (Cloak of Resistance, etc.) — resistance/luck/… save bonuses.
      (typeof Equipment !== "undefined" && Equipment.getActiveSaveBonuses) ? Equipment.getActiveSaveBonuses() : null,
      // Shaped soulmelds — the rows are the DB's canonical `bonuses` with the
      // invested essentia already folded into `amount`, so they arrive here in
      // exactly the shape every other source uses.
      (typeof SoulmeldEffects !== "undefined" && SoulmeldEffects.getActiveSaveBonuses) ? SoulmeldEffects.getActiveSaveBonuses() : null,
      // The Buff Stack (Resistance, Bless's fear save, an enemy's Bane).
      (typeof Buffs !== "undefined" && Buffs.getActiveSaveBonuses) ? Buffs.getActiveSaveBonuses() : null,
    ]) {
      if (!src) continue;
      if (src.direct) {
        for (const k of ["fort", "ref", "will"]) {
          if (Array.isArray(src.direct[k])) {
            for (const sb of src.direct[k]) pushSave({ ...sb, save: k });
          }
        }
      }
      if (Array.isArray(src.situational)) bonuses.saveSituational.push(...src.situational);
    }

    // Race + template AC bonuses (structured `bonuses`, bonus_type=ac).
    // Unconditional ones become protItem-shaped rows the AC onion resolves
    // with 3.5 stacking (size/natural excluded — handled by their own
    // fields); conditional ones are listed in the Defense Onion section.
    bonuses.acItems = [];
    bonuses.acSituational = [];
    for (const src of [
      (typeof RacePicker !== "undefined" && RacePicker.getActiveACBonuses) ? RacePicker.getActiveACBonuses() : null,
      (typeof TemplatePicker !== "undefined" && TemplatePicker.getActiveACBonuses) ? TemplatePicker.getActiveACBonuses() : null,
      (typeof ClassPicker !== "undefined" && ClassPicker.getActiveACBonuses) ? ClassPicker.getActiveACBonuses() : null,
      (typeof Feats !== "undefined" && Feats.getActiveACBonuses) ? Feats.getActiveACBonuses() : null,
      (typeof TraitPicker !== "undefined" && TraitPicker.getActiveACBonuses) ? TraitPicker.getActiveACBonuses() : null,
      // Shaped soulmelds. Unlike the sources above these ALSO carry natural
      // armor, which the shared categorizer drops by design — SoulmeldEffects
      // adds those rows itself, because a soulmeld's natural armor is not in
      // the #ac-natural field the way a race's is.
      (typeof SoulmeldEffects !== "undefined" && SoulmeldEffects.getActiveACBonuses) ? SoulmeldEffects.getActiveACBonuses() : null,
      // Combat Expertise (a DODGE bonus — stacks, applies to touch, lost when
      // flat-footed) and the Power Attack penalty Heedless Charge moves onto
      // AC (untyped, applies everywhere). Two rows, because netting them made
      // flat-footed AC wrong.
      (typeof CombatOptions !== "undefined" && CombatOptions.getActiveACBonuses) ? CombatOptions.getActiveACBonuses() : null,
      // The Buff Stack (Shield of Faith, Mage Armor, Barkskin's enhancement
      // to natural armor in its own best-of bucket).
      (typeof Buffs !== "undefined" && Buffs.getActiveACBonuses) ? Buffs.getActiveACBonuses() : null,
    ]) {
      if (!src) continue;
      if (Array.isArray(src.items)) bonuses.acItems.push(...src.items);
      if (Array.isArray(src.situational)) bonuses.acSituational.push(...src.situational);
    }

    // Initiative bonuses (structured `bonuses`, bonus_type=initiative).
    // Unconditional ones stay a TYPED list so character.js stacks them
    // cross-source (Quick Reconnoiter untyped + Streetfighter competence
    // sum; two competence sources don't); conditional ones render as a
    // note under the Initiative block.
    bonuses.initiativeTyped = [];
    bonuses.initiativeSituational = [];
    for (const src of [
      (typeof ClassPicker !== "undefined" && ClassPicker.getActiveInitiativeBonuses) ? ClassPicker.getActiveInitiativeBonuses() : null,
      (typeof Feats !== "undefined" && Feats.getActiveInitiativeBonuses) ? Feats.getActiveInitiativeBonuses() : null,
      (typeof TraitPicker !== "undefined" && TraitPicker.getActiveInitiativeBonuses) ? TraitPicker.getActiveInitiativeBonuses() : null,
      // Bluesteel Bracers is the whole reason: +2 insight initiative while
      // shaped. (Its arms bind extends the same bonus to allies, which
      // DND35.flatBonusRowOk drops from the character's own total by scope.)
      (typeof SoulmeldEffects !== "undefined" && SoulmeldEffects.getActiveInitiativeBonuses) ? SoulmeldEffects.getActiveInitiativeBonuses() : null,
      (typeof Buffs !== "undefined" && Buffs.getActiveInitiativeBonuses) ? Buffs.getActiveInitiativeBonuses() : null,
    ]) {
      if (!src) continue;
      if (Array.isArray(src.direct)) bonuses.initiativeTyped.push(...src.direct);
      if (Array.isArray(src.situational)) bonuses.initiativeSituational.push(...src.situational);
    }

    // Weapon Focus / Spell Focus (parameterized feats). Weapon Focus feeds the
    // per-attack calculator (character.js matches the weapon name); Spell Focus
    // is surfaced as a per-school DC note by spells.js (the DC display is
    // per-level, not per-school, so it annotates rather than folds in).
    bonuses.weaponFocus = (typeof Feats !== "undefined" && Feats.getWeaponFocusBonuses)
      ? Feats.getWeaponFocusBonuses() : {};
    bonuses.spellFocus = (typeof Feats !== "undefined" && Feats.getSpellFocusBonuses)
      ? Feats.getSpellFocusBonuses() : {};
    // Weapon Specialization is the damage-side twin of Weapon Focus — same
    // weapon-name matching, +2 damage instead of +1 attack. Consumed by
    // damage-calc.js on each attack row.
    bonuses.weaponSpec = (typeof Feats !== "undefined" && Feats.getWeaponSpecBonuses)
      ? Feats.getWeaponSpecBonuses() : {};

    // Improved Natural Attack steps a chosen natural weapon's damage up the
    // PHB/MM progression. Same weapon-name matching as the two above, and the
    // same table a soulmeld bind uses when it says "as if you were one size
    // category larger" — one rule, two sources.
    bonuses.naturalAttackSteps =
      (typeof Feats !== "undefined" && Feats.getNaturalAttackSteps)
        ? Feats.getNaturalAttackSteps() : {};

    // Combat options (Power Attack / Combat Expertise / Heedless Charge). Only
    // the AC half arrives here: Combat Expertise's dodge bonus, less whatever
    // Power Attack penalty Heedless Charge moved onto AC. The attack and damage
    // halves are read directly by their own calculators, which need the raw
    // numbers rather than a sum.
    // Combat options now arrive TYPED, through acItems above — see
    // CombatOptions.getActiveACBonuses for why netting them into one number
    // was wrong. What REMAINS in `bonuses.ac` is deliberate and correct: Rage's
    // "-2 penalty to Armor Class" and the condition penalties (Blinded -2,
    // Cowering -2, Stunned -2, Pinned -4, Squeezing -4) are all UNTYPED
    // penalties in their own printed text, and an untyped penalty applies to
    // normal, touch and flat-footed AC alike — which is exactly what this
    // bucket does. They are not oversights left behind.

    // Soulmeld AC now arrives TYPED, through acItems above, rather than as a
    // lump in `bonuses.ac`. That bucket is added to the full, touch AND
    // flat-footed totals alike, which was wrong three ways for soulmelds:
    // natural armor (Totem Avatar, Wormtail Belt) inflated touch AC, an armor
    // bonus (Ankheg Breastplate) did the same, and a dodge bonus (Riding
    // Bracers) survived being flat-footed — the one bonus type you actually
    // lose. Attack and damage are still read per-weapon by the damage
    // calculator, which needs to know what KIND of weapon it is before
    // deciding whether a natural-only effect applies.

    // Grapple-check feat bonus (Improved Grapple +4). Flat, folded into the
    // grapple total by character.js and shown as a labelled Feat component.
    bonuses.grapple = (typeof Feats !== "undefined" && Feats.getGrappleBonus)
      ? Feats.getGrappleBonus() : { amount: 0, sources: [] };
    // Grapple bonuses from worn magic items, typed and already stacked
    // (report rmwvczl2a-4w47). Its own component, shown as the Item box.
    bonuses.grappleItem = (typeof Equipment !== "undefined" && Equipment.getActiveGrappleBonus)
      ? Equipment.getActiveGrappleBonus() : { amount: 0, sources: [] };

    // Movement speed (per-mode add/set + fly-encumbered flag). Each source
    // returns a RAW list of speed bonuses; categorize once so typed adds stack
    // correctly across sources. character.js layers the result onto the boxes.
    const speedRaw = [];
    for (const mod of [
      typeof RacePicker !== "undefined" ? RacePicker : null,
      typeof TemplatePicker !== "undefined" ? TemplatePicker : null,
      typeof ClassPicker !== "undefined" ? ClassPicker : null,
      typeof Feats !== "undefined" ? Feats : null,
      typeof ClassFeatures !== "undefined" ? ClassFeatures : null,
      typeof Bloodline !== "undefined" ? Bloodline : null,
      typeof Conditions !== "undefined" ? Conditions : null,
      // Cerulean Sandals (+5 ft land per essentia), Worg Pelt's feet bind,
      // Lamia Belt, Kraken Mantle's swim rate.
      typeof SoulmeldEffects !== "undefined" ? SoulmeldEffects : null,
      // Longstrider, Expeditious Retreat (enhancement: the better one applies).
      typeof Buffs !== "undefined" ? Buffs : null,
    ]) {
      if (mod && typeof mod.getActiveSpeedBonuses === "function") {
        const s = mod.getActiveSpeedBonuses();
        if (Array.isArray(s)) speedRaw.push(...s);
      }
    }
    bonuses.speed = DND35.categorizeSpeedBonuses(speedRaw);

    return bonuses;
  }

  // ============================================================
  // Recalculate everything (orchestrator)
  // ============================================================
  // ---- batching ------------------------------------------------------------
  //
  // A full recalc is not cheap: it walks every ability, skill, save, attack row
  // and aggregator on the sheet. Setting one field is fine, but an INBOUND
  // WRITE from the live bus sets several at once, and each one dispatches an
  // `input` event that the delegated handler turns into its own recalc — five
  // fields cost six passes, five of which are thrown away by the sixth.
  //
  // So a caller that knows it is about to change several things can suspend
  // recalculation and resume once. Anything that asks for a recalc while
  // suspended is COALESCED, not dropped: `pending` remembers that someone
  // wanted one, and resuming runs exactly one.
  //
  // The counter is a counter rather than a boolean so nesting cannot leave it
  // stuck half-open, and every caller must use try/finally — a throw between
  // suspend and resume would otherwise wedge the sheet in a state where
  // nothing recalculates and everything still looks fine.
  let recalcSuspended = 0;
  let recalcPending = false;

  function suspendRecalc() { recalcSuspended += 1; }

  function resumeRecalc(runIfPending = true) {
    recalcSuspended = Math.max(0, recalcSuspended - 1);
    if (recalcSuspended > 0) return false;
    const wanted = recalcPending;
    recalcPending = false;
    if (wanted && runIfPending) recalcAll();
    return wanted;
  }

  // Run `fn` with recalculation suspended, then recalc ONCE if anything asked.
  // try/finally is not optional here — see above.
  function batchRecalc(fn) {
    suspendRecalc();
    try { return fn(); }
    finally { resumeRecalc(); }
  }

  function recalcAll() {
    if (recalcSuspended > 0) { recalcPending = true; return; }
    const bonuses = collectActiveBonuses();
    const getModWithBonuses = (ability) => getAbilityMod(ability, bonuses.abilities);
    // Bonus spells and bonus PP only: the modifier without the Buff Stack's rows.
    bonuses.bonusSpellAbilityMod = (ability) => getAbilityMod(ability, bonuses.abilitiesNoBuffs);
    // The soulmeld cap's Constitution: base + racial + template + the persistent
    // (non-Buff-Stack) rows, WITHOUT the Temp field (Ryan, 2026-12-08: "no,
    // temporary effects shouldn't change it (though items giving a persistent
    // bonus should)"). magic_of_incarnum_oef.txt L1858-1864.
    bonuses.soulmeldCapConScore = getAbilityScore("CON", bonuses.abilitiesNoBuffs,
                                                  { includeTemp: false });

    Character.recalc(getModWithBonuses, bonuses);
    Skills.recalc(getModWithBonuses);
    // Creature-ability save DCs on the Special Abilities rows (ability-dc.js).
    if (typeof AbilityDC !== "undefined") AbilityDC.recalc(getModWithBonuses);
    // Feat-granted spell access (Mother Cyst's necrotic cyst spells, …).
    // Runs BEFORE Spells.recalc so any rows it adds or strips are counted
    // by the same pass. Idempotent and cheap when the character has none
    // of the catalogued feats, which is the overwhelmingly common case.
    if (typeof ClassPicker !== "undefined" && ClassPicker.syncFeatSpellAdditions) {
      ClassPicker.syncFeatSpellAdditions();
    }
    Spells.recalc(getModWithBonuses, bonuses);
    Equipment.updatePaperDoll();
    if (typeof ClassPicker !== "undefined" && ClassPicker.refreshMeldshapingCounts) {
      ClassPicker.refreshMeldshapingCounts();
    }
    if (Equipment.setSoulmeldCapCon) Equipment.setSoulmeldCapCon(bonuses.soulmeldCapConScore);

    // Re-run the audit after every recalc so the floating widget
    // reflects current state across all tabs.
    if (typeof Audit !== "undefined") {
      document.dispatchEvent(new Event("audit-refresh"));
    }

    // Visual indicator for rage
    const rageSection = $("#rage-section");
    if (rageSection) {
      rageSection.classList.toggle("rage-active", $("#rage-active")?.checked || false);
    }
  }

  // ============================================================
  // Save / Load / Export / Import
  // ============================================================
  function collectData() {
    return Object.assign({},
      Character.collectData(),
      Equipment.collectData(),
      Spells.collectData(),
      Feats.collectData(),
      Companion.collectData(),
      ClassFeatures.collectData(),
      typeof Bloodline !== "undefined" ? Bloodline.collectData() : {},
      typeof Conditions !== "undefined" ? Conditions.collectData() : {},
      typeof DefenseRiders !== "undefined" ? DefenseRiders.collectData() : {},
      typeof CombatOptions !== "undefined" ? CombatOptions.collectData() : {},
      typeof SoulmeldEffects !== "undefined" ? SoulmeldEffects.collectData() : {},
      typeof Buffs !== "undefined" ? Buffs.collectData() : {},
      typeof StaffUse !== "undefined" ? StaffUse.collectData() : {},
      typeof Senses !== "undefined" ? Senses.collectData() : {},
      typeof Audit !== "undefined" ? Audit.collectData() : {},
      typeof CharacterHistory !== "undefined" ? CharacterHistory.collectData() : {},
      typeof BookFilter !== "undefined" ? BookFilter.collectData() : {},
      typeof HomebrewFilter !== "undefined" ? HomebrewFilter.collectData() : {},
      { skills: Skills.collectData(), customSkills: Skills.collectCustomSkills() }
    );
  }

  // A save only holds the fields that existed when it was written, and the
  // loaders skip a key the save lacks. So a field missing from this save kept
  // the PREVIOUS character's value, and the next Save wrote it in: load Kell
  // (fly 50) then an older save, and that character could fly. Each field a save
  // owns therefore goes back to the page's own default first.
  //
  // This resets the FIELDS, not the data, and that is deliberate. Filling the
  // absent keys into `data` looks equivalent and destroys saves: many loaders
  // read a missing key as "old save, migrate" (ability-ac-bonuses, history,
  // legacy skills). The keys come from collectData so a new field is covered
  // without touching this list, and the HTML defaults need no snapshot, so they
  // can't capture anything typed before the first load (see resetToDefault for
  // the one kind of input that breaks that).
  function resetSavedFields() {
    let keys = [];
    try {
      keys = Object.keys(collectData());
    } catch (e) {
      console.warn("[app] could not list saved fields before load:", e);
    }
    keys.forEach((key) => {
      // Temp adjustments are saved under a different key than their field.
      const el = document.getElementById(key.replace(/-temp-adj$/, "-temp"));
      if (el && el.matches("input, select, textarea")) resetToDefault(el);
    });
    // Not saved, but they apply a class to whoever is loaded next.
    ["class-lookup", "class-lookup-level"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) resetToDefault(el);
    });
  }

  function resetToDefault(el) {
    if (el.type === "checkbox" || el.type === "radio") {
      el.checked = el.defaultChecked;
    } else if (el.tagName === "SELECT") {
      const opt = [...el.options].find((o) => o.defaultSelected) || el.options[0];
      el.value = opt ? opt.value : "";
    } else if (el.type === "hidden") {
      // On a hidden input, assigning .value also rewrites the value attribute, so
      // its defaultValue is just the last value it held. The *-template backing
      // fields kept the previous character's template adjustments this way. Every
      // hidden field a save owns starts blank.
      el.value = "";
    } else {
      el.value = el.defaultValue;
    }
  }

  // Which class, race, deity or item filled a field. These sit on fields the
  // page keeps for its whole life, and each marker means "I may overwrite this",
  // so one left behind lets the previous character's choices rewrite this one's
  // values: its natural armor on a race pick, its alignment on a deity pick, its
  // rage rounds on a class removal. Save then persisted the leaked markers too.
  // data-from-* is matched by pattern so a new marker of that name is covered.
  function clearFieldOwnership() {
    $$("input, select, textarea").forEach((el) => {
      [...el.attributes].forEach(({ name }) => {
        if (name.startsWith("data-from-") && !name.endsWith("-wired")) el.removeAttribute(name);
      });
      delete el.dataset.raceOwned;
      delete el.dataset.mcComputed;
      // A worn item locks its body slot. The item rows get rebuilt, so nothing
      // would ever unlock it.
      if (el.dataset.ownedBy) {
        delete el.dataset.ownedBy;
        el.readOnly = false;
      }
    });
  }

  // Race, deity, template and class details for whatever was last picked. Nothing
  // re-renders them on load, and the race panel's "+ Add" chips act on the sheet.
  function clearInfoPanels() {
    $$(".race-info").forEach((panel) => {
      panel.innerHTML = "";
      panel.style.display = "none";
    });
  }

  // The Savage Species walk (2026-09-08) renamed the monster classes: the class
  // "Ogre (Monster Class)" is now "Ogre", and the old name went to a RACE entry
  // holding the class's starting traits. A save still naming the class the old
  // way lost its link to the DB: no progressions, so no correct level-ups.
  //
  // Only the fields that identify the CLASS are rewritten, and #char-race on
  // purpose is not: there the old name is correct, and it is that race entry. The
  // next Save writes the new names, so each save heals itself.
  function renameMonsterClasses(data) {
    const fix = (s) => (typeof s === "string" ? s.split(" (Monster Class)").join("") : s);
    const fixRows = (rows, keys) => {
      if (!Array.isArray(rows)) return;
      rows.forEach((row) => {
        if (row && typeof row === "object") keys.forEach((k) => { if (k in row) row[k] = fix(row[k]); });
      });
    };
    fixRows(data._multiclass, ["className"]);
    fixRows(data._multiclassB, ["className"]);
    fixRows(data.history, ["class_taken", "class_taken_b"]);
    // Row text carries the class as a "[Mind Flayer 15]" tag the level-up sync
    // matches on, so it has to move with fromClass.
    if (Array.isArray(data.specialAbilities)) {
      fixRows(data.specialAbilities.filter((r) => r && r.fromClass), ["fromClass", "text"]);
    }
    const markers = data._fromClassMarkers;
    if (markers && typeof markers === "object") {
      Object.keys(markers).forEach((id) => { markers[id] = fix(markers[id]); });
    }
    if (Array.isArray(data.auditDismissed)) data.auditDismissed = data.auditDismissed.map(fix);
    if ("char-class" in data) data["char-class"] = fix(data["char-class"]);
  }

  function loadData(data) {
    if (!data) return;
    renameMonsterClasses(data);
    // The reset and the loaders fill fields and dispatch synthetic input
    // events, and every one of those ran a full recalcAll (with its audit)
    // synchronously: 27 of them on a Quall load (Ryan, 2026-12-01: "loading
    // Quall takes 10-15 s"). Batched: they run with recalculation suspended,
    // then ONE recalc, so reconcileClassPillars below reads a fully computed
    // sheet rather than whatever the last mid-load recalc left. try/finally,
    // as batchRecalc's note says.
    suspendRecalc();
    try {
      resetSavedFields();
      clearFieldOwnership();
      clearInfoPanels();
      if (typeof RaceUnify !== "undefined" && RaceUnify.reset) RaceUnify.reset();
      Character.loadData(data, getAbilityMod);
      Equipment.loadData(data);
      Spells.loadData(data);
      Feats.loadData(data);
      Companion.loadData(data);
      ClassFeatures.loadData(data);
      if (typeof Bloodline !== "undefined") Bloodline.loadData(data);
      if (typeof Conditions !== "undefined") Conditions.loadData(data);
      if (typeof DefenseRiders !== "undefined") DefenseRiders.loadData(data);
      if (typeof CombatOptions !== "undefined") CombatOptions.loadData(data);
      if (typeof SoulmeldEffects !== "undefined") SoulmeldEffects.loadData(data);
      // After DefenseRiders.loadData: its buff: rider rows are re-pushed (and
      // stale ones swept) from the stack this restores.
      if (typeof Buffs !== "undefined") Buffs.loadData(data);
      // After Equipment.loadData, whose gear rows it reads.
      if (typeof StaffUse !== "undefined") StaffUse.loadData(data);
      if (typeof Senses !== "undefined") Senses.loadData(data);
      if (typeof Audit !== "undefined") Audit.loadData(data);
      if (typeof BookFilter !== "undefined") BookFilter.loadData(data);
      if (typeof HomebrewFilter !== "undefined") HomebrewFilter.loadData(data);
      if (data.skills) Skills.loadData(data.skills, getAbilityMod);
      else Skills.build(getAbilityMod);
      Skills.loadCustomSkills(data.customSkills || [], getAbilityMod);
      // CharacterHistory runs LAST so it can reconstruct from current
      // totals if the saved data has no history field (migration path).
      // The reconstruction inputs (applied classes, current feat names,
      // per-class hit dies) are read off the now-populated state.
      if (typeof CharacterHistory !== "undefined") {
        const pickedClasses = (typeof ClassPicker !== "undefined" &&
                    typeof ClassPicker.getState === "function")
          ? ClassPicker.getState() : [];
        const pickedClassesB = (typeof ClassPicker !== "undefined" &&
                    typeof ClassPicker.isGestalt === "function" &&
                    ClassPicker.isGestalt() &&
                    typeof ClassPicker.getStateB === "function")
          ? ClassPicker.getStateB() : [];
        const tlFeats = collectFeatsForTimeline();
        const opts = {
          classes: pickedClasses,
          feats: tlFeats.regular,
          options: {
            pathfinderFeats: false,
            hitDieByClass: collectHitDiceFromDB(pickedClasses.concat(pickedClassesB)),
            grantsHitDie: ClassPicker.grantsHitDie,
            classesB: pickedClassesB,
            bonusFeats: tlFeats.bonus,
          },
        };
        CharacterHistory.loadData(data, opts);
      }
      if (typeof BuildTimeline !== "undefined") BuildTimeline.render();
    } finally {
      resumeRecalc(false);
    }
    recalcAll();
    // Now that every caster panel exists (Spells.loadData ran above), re-derive
    // the class-driven count fields so their auto-fill markers get re-stamped
    // (the class hook ran before the panels existed). Without this, a loaded
    // character's invocation grade / maneuver counts / etc. froze on level-up.
    if (typeof ClassPicker !== "undefined" && ClassPicker.reconcileClassPillars) {
      ClassPicker.reconcileClassPillars();
    }
    recalcAll();
    setTimeout(autoExpandAll, 20);
  }

  // Helper used by CharacterHistory reconstruction. Gathers feat names
  // from the Feats tab's textareas (first line of each .feat-entry,
  // stripped of trailing parentheticals) so we can lay them onto the
  // RAW feat schedule when reconstructing a missing history.
  // Query the DB for each applied class's hit_die value so reconstruct-
  // FromTotals can populate the per-level hp_rolled with the right
  // average (Wizard d4 = 3 HP / level after L1, etc.) instead of
  // falling back to its generic d8 default.
  function collectHitDiceFromDB(pickedClasses) {
    const dbUp = typeof DB !== "undefined" && DB.isLoaded();
    const out = {};
    for (const c of pickedClasses) {
      if (!c.className) continue;
      // A custom class carries its own Hit Die (custom-class.js), and is never the
      // DB's class of that name.
      if (c.custom) {
        if (c.hitDie) out[c.className] = parseInt(c.hitDie, 10) || 8;
        continue;
      }
      if (!dbUp) continue;
      const row = DB.queryOne(
        "SELECT json_extract(data, '$.hit_die') AS hd FROM entry " +
        "WHERE type IN ('class','prc') AND name = :n COLLATE NOCASE LIMIT 1",
        { ":n": c.className });
      if (row && row.hd) out[c.className] = parseInt(row.hd, 10) || 8;
    }
    return out;
  }

  function collectCurrentFeatNames() {
    const out = [];
    for (const el of document.querySelectorAll("#feats-container .feat-entry")) {
      const raw = (el.value || "").trim();
      if (!raw) continue;
      const firstLine = raw.split(/\r?\n/)[0].trim();
      const stripped = firstLine.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (stripped) out.push(stripped);
    }
    return out;
  }

  // Split the Feats tab into player-chosen feats (which fill the PHB feat-level
  // schedule) and auto-granted BONUS feats (class / bloodline), each carrying
  // the level it's granted at via `data-feat-level` (stamped by the injecting
  // module). Feeds CharacterHistory.reconstructFromTotals so bonus feats land
  // at their true level in the Build Timeline (report rmso7oje3).
  function collectFeatsForTimeline() {
    const regular = [];
    const bonus = [];
    for (const row of document.querySelectorAll("#feats-container .feat-row")) {
      const ta = row.querySelector(".feat-entry");
      const raw = ((ta && ta.value) || "").trim();
      if (!raw) continue;
      const name = raw.split(/\r?\n/)[0].trim().replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (!name) continue;
      const lvlAttr = row.dataset.featLevel;
      if (lvlAttr != null && lvlAttr !== "") {
        bonus.push({ name, level: parseInt(lvlAttr, 10) || 1 });
      } else {
        regular.push(name);
      }
    }
    return { regular, bonus };
  }

  // ---- Persistence ----
  //
  // All save / load / delete operations route through SaveBackend
  // (save-backend.js), which transparently picks server mode (Python
  // save_server.py serving /api/saves over filesystem-backed JSON)
  // when available, falling back to localStorage when the page is
  // served by plain `python -m http.server`. The functions below
  // are async because SaveBackend is async — call sites are event
  // handlers, which handle async functions fine.

  // The qualified name (folder + name) of the currently-loaded
  // character. Set on loadCharacter; cleared on newCharacter. When
  // set, saveCharacter writes to that path so loading active/Dust
  // and pressing Save overwrites saves/active/Dust.json rather than
  // duplicating to saves/dust.json.
  //
  // Exposed via window.AppState so the character-list modal can
  // read + write it (clicking a row should update it, and the
  // modal's "Save here" form needs to set it before saving).
  let currentQualifiedName = null;
  window.AppState = {
    get currentQualifiedName() { return currentQualifiedName; },
    set currentQualifiedName(v) { currentQualifiedName = v; },
  };

  // Folder a brand-new character lands in. `active/` is the working
  // set — it's what the dropdown surfaces and where in-play sheets
  // live — so defaulting a first Save to the root scattered new
  // characters outside the folder structure and made every one of
  // them a manual move (report rms26388y-kg4c).
  const DEFAULT_SAVE_FOLDER = 'active';

  // Decide which qualified name a Save click should write to.
  //   - If a character was loaded from a specific path, overwrite
  //     that path (preserves folder organization).
  //   - Else default to active/<char-name>.
  // Returns null if there's no usable name (e.g. fresh sheet with
  // an empty char-name field) — caller should handle that case.
  function resolveSaveTarget(data) {
    if (currentQualifiedName) return currentQualifiedName;
    const bare = (data["char-name"] || "").trim();
    return bare ? `${DEFAULT_SAVE_FOLDER}/${bare}` : null;
  }

  // The dropdown is for QUICK ACCESS to the working set, not the
  // full library (which could be 400+ entries — far too many to
  // scroll through). Limit it to:
  //   - root saves    (folder === '')
  //   - saves/active/ (folder === 'active')
  // The list-view modal (📂 button) handles the full library
  // including saves/library/ and any future custom folders.
  function isDropdownVisible(entry) {
    return !entry.folder || entry.folder === 'active';
  }

  async function updateCharacterSelect() {
    const select = $("#character-select");
    let entries = [];
    try {
      entries = await SaveBackend.list();
    } catch (e) {
      console.warn('[app] failed to list saves:', e);
      // Render an empty dropdown but don't blank the page — user can
      // still hand-type a name and save.
    }
    // Active / root saves only — full library lives in the modal.
    entries = entries.filter(isDropdownVisible)
      .sort((a, b) => a.qualified.localeCompare(b.qualified));
    select.innerHTML = '<option value="">-- Saved Characters --</option>';
    entries.forEach((e) => {
      const opt = document.createElement("option");
      opt.value = e.qualified;
      // Show "active/Dust" so the user can distinguish from a root
      // "Dust" if both somehow exist.
      opt.textContent = e.qualified;
      select.appendChild(opt);
    });
    // Re-sync the selection so the dropdown reflects what's loaded.
    if (currentQualifiedName) {
      select.value = currentQualifiedName;
    }
  }

  async function saveCharacter() {
    const data = collectData();
    const target = resolveSaveTarget(data);
    if (!target) {
      showNotification(
        'Cannot save: enter a character name first.', true);
      return;
    }
    const savingFrom = currentQualifiedName;
    try {
      await SaveBackend.save(target, data);
    } catch (e) {
      console.error('[app] save failed:', e);
      showNotification(`Save failed: ${e.message}`, true);
      return;
    }
    // A load can finish while the save is in flight. Pointing the sheet back at
    // the old file would make the next Save overwrite it with this character.
    if (currentQualifiedName === savingFrom) currentQualifiedName = target;
    await updateCharacterSelect();
    const where = SaveBackend.mode === 'server'
      ? ` (to ${target})` : '';
    showNotification(`Saved!${where}`);
  }

  async function loadCharacter(qualified) {
    let data;
    try {
      data = await SaveBackend.load(qualified);
    } catch (e) {
      console.error('[app] load failed:', e);
      showNotification(`Load failed: ${e.message}`, true);
      return;
    }
    if (data) {
      loadData(data);
      currentQualifiedName = qualified;
      // Sync the dropdown so it shows what was just loaded (even
      // when loaded via the modal, which is the common case for
      // library/ characters).
      const select = $("#character-select");
      if (select) {
        // If the loaded character isn't in the dropdown (i.e. it
        // came from saves/library/), refresh the dropdown to NOT
        // show it as selected — leave the dropdown's first item.
        if (isDropdownVisible({ folder: SaveBackend.parseQualified(qualified).folder })) {
          select.value = qualified;
        } else {
          select.value = '';
        }
      }
      showNotification(`"${qualified}" loaded!`);
    } else {
      showNotification(`"${qualified}" not found.`, true);
    }
  }

  async function deleteCharacter() {
    const qualified = $("#character-select").value;
    if (!qualified) return;
    if (!confirm(`Delete "${qualified}"?`)) return;
    try {
      await SaveBackend.delete(qualified);
    } catch (e) {
      console.error('[app] delete failed:', e);
      showNotification(`Delete failed: ${e.message}`, true);
      return;
    }
    if (currentQualifiedName === qualified) currentQualifiedName = null;
    await updateCharacterSelect();
    showNotification(`"${qualified}" deleted.`);
  }

  // Expose loadCharacter so the list-view modal can call it.
  // showNotification gets exposed below (after its definition) — it's
  // declared further down in this IIFE, so we do that wiring in a
  // separate window.App assignment near the notification block.
  window.App = window.App || {};
  window.App.loadCharacter = loadCharacter;
  window.App.updateCharacterSelect = updateCharacterSelect;

  // First-run migration prompt: shown ONCE if SaveBackend is in
  // server mode AND legacy localStorage has saves AND the user
  // hasn't already answered the prompt. After they answer (either
  // way) we set MIGRATION_DONE_KEY so the banner doesn't reappear.
  async function maybeOfferMigration() {
    await SaveBackend.ready;
    if (SaveBackend.mode !== 'server') return;
    if (!SaveBackend.hasLocalStorageSaves()) return;
    if (localStorage.getItem(SaveBackend.MIGRATION_DONE_KEY)) return;

    // Inline banner (not a modal — non-blocking, dismissable).
    const banner = document.createElement('div');
    banner.id = 'save-migration-banner';
    // Position in styles.css (#save-migration-banner): centred on the sheet,
    // which is narrower while the lookup is docked.
    banner.style.cssText =
      'background:var(--slate-2b3050);color:var(--blue-dde);padding:0.75rem 1rem;border-radius:6px;' +
      'border:1px solid var(--slate-557);box-shadow:0 4px 16px rgba(var(--shadow-rgb), 0.5);' +
      'font-size:0.9rem;max-width:540px;z-index:2000;display:flex;' +
      'gap:0.5rem;align-items:center;flex-wrap:wrap;';
    banner.innerHTML =
      '<span><b>Local save server detected.</b> Found ' +
      '<b>' + Object.keys(JSON.parse(
          localStorage.getItem(SaveBackend.CHARACTERS_KEY) || '{}'
        )).length + '</b> ' +
      'saves in browser storage. Migrate them to the server so they ' +
      'survive port / browser changes?</span>' +
      '<button id="mig-yes" style="background:var(--slate-557);color:white;border:0;' +
      'padding:0.4rem 0.8rem;border-radius:4px;cursor:pointer;">' +
      'Migrate</button>' +
      '<button id="mig-no" style="background:transparent;color:var(--gray-bbb);' +
      'border:1px solid var(--slate-557);padding:0.4rem 0.8rem;border-radius:4px;' +
      'cursor:pointer;">Keep in browser</button>';
    document.body.appendChild(banner);

    banner.querySelector('#mig-yes').addEventListener('click', async () => {
      banner.querySelector('#mig-yes').disabled = true;
      banner.querySelector('#mig-yes').textContent = 'Migrating…';
      try {
        const r = await SaveBackend.migrateFromLocalStorage();
        localStorage.setItem(
          SaveBackend.MIGRATION_DONE_KEY,
          new Date().toISOString());
        banner.remove();
        const note = r.errors.length
          ? `Migrated ${r.copied} of ${r.total}. ` +
            `${r.errors.length} failed — check console for details.`
          : `Migrated ${r.copied} of ${r.total} saves to server.`;
        showNotification(note, r.errors.length > 0);
        await updateCharacterSelect();
      } catch (e) {
        console.error('[app] migration failed:', e);
        showNotification(`Migration failed: ${e.message}`, true);
      }
    });
    banner.querySelector('#mig-no').addEventListener('click', () => {
      localStorage.setItem(
        SaveBackend.MIGRATION_DONE_KEY,
        new Date().toISOString());
      banner.remove();
    });
  }

  function exportCharacter() {
    const data = collectData();
    const name = data["char-name"] || "character";
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name.replace(/[^a-z0-9]/gi, "_")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importCharacter(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        // An imported character has no file of its own yet. Keeping the pointer
        // meant the next Save overwrote whichever character was loaded before.
        currentQualifiedName = null;
        const select = $("#character-select");
        if (select) select.value = "";
        loadData(data);
        showNotification("Character imported!");
      } catch {
        showNotification("Error: Invalid file format.", true);
      }
    };
    reader.readAsText(file);
  }

  function newCharacter() {
    if (!confirm("Start a new character? Unsaved changes will be lost.")) return;
    // Reset the loaded-character pointer so the next Save creates a
    // new file rather than overwriting the previous one.
    currentQualifiedName = null;
    clearFieldOwnership();
    clearInfoPanels();
    $$("input, select, textarea").forEach((el) => {
      if (el.type === "checkbox") el.checked = (el.id === "armor-worn" || el.id === "shield-worn");
      else if (el.tagName === "SELECT") el.selectedIndex = el.id === "char-size" ? 4 : 0;
      else el.value = el.type === "number" && el.defaultValue ? el.defaultValue : "";
    });

    // NB: no Character.addAttack() here — Character.loadData({}) below
    // clears #attacks-container and adds nothing back, so the seed row this
    // used to add has never survived. (Pre-existing; the New button has
    // always produced zero attack rows, unlike a fresh page load which
    // seeds one. Left as-is: the report named Feats / Special Abilities /
    // Equipment, not attacks.)
    Character.resetAttacks();
    Skills.resetCustomSkills();
    Skills.build(getAbilityMod);
    // Feats / Special Abilities / Gear start EMPTY — each has its own
    // "+ Add" button, and pre-seeded blank rows are rows the player has to
    // notice are blank, delete, or scroll past (report rms8uiy6j-hvqk).
    Feats.loadData({});
    // Empties gear and magic items, and also clears the slot soulmelds and totem
    // the input-reset loop above only half-clears (their essentia pips stayed).
    Equipment.loadData({});
    // Character.loadData triggers class-picker's persistence hook,
    // which clears `pickedClasses` and re-renders the chip list.
    // Without this, classes from the previous character stay
    // visually applied (reported 2026-05-16).
    Character.loadData({}, getAbilityMod);
    Spells.loadData({});
    Companion.loadData({});
    // Class customizations (ACFs / sub levels) live in a DOM list +
    // a JS Map, neither of which the generic input-reset loop above
    // clears — so without this the previous character's customizations
    // bleed into the fresh sheet (reported 2026-05-29). loadData({})
    // empties the list, the Map, and re-renders the empty state.
    ClassFeatures.loadData({});
    // Bloodline selection lives in a JS state object + a DOM panel the
    // generic input-reset loop only half-clears (it blanks the input
    // but not the module's internal `state`). loadData({}) resets both
    // so the previous character's bloodline + its ability bumps don't
    // bleed into the fresh sheet.
    if (typeof Bloodline !== "undefined") Bloodline.loadData({});
    // These keep their state in JS or in rows the reset loop only half-clears
    // (DR rows kept the amount and lost the bypass, so DR 10/cold iron became
    // DR 10/-). loadData runs each of them, so New has to as well; the test
    // "save: New Character resets every module loadData does" holds the two in
    // step. The book and homebrew filters stay out on purpose: they are campaign
    // scope, and a new sheet in the same session is usually the same campaign.
    if (typeof Conditions !== "undefined") Conditions.loadData({});
    if (typeof DefenseRiders !== "undefined") DefenseRiders.loadData({});
    if (typeof CombatOptions !== "undefined") CombatOptions.loadData({});
    if (typeof SoulmeldEffects !== "undefined") SoulmeldEffects.loadData({});
    if (typeof Buffs !== "undefined") Buffs.loadData({});
    if (typeof StaffUse !== "undefined") StaffUse.loadData({});
    if (typeof Senses !== "undefined") Senses.loadData({});
    if (typeof Audit !== "undefined") Audit.loadData({});
    // Clear the unified Race field's collision resolutions (Centaur/Gnoll
    // standard-vs-monster choices) so they don't carry into a new sheet.
    if (typeof RaceUnify !== "undefined" && RaceUnify.reset) RaceUnify.reset();
    // H1 (2026-05-16 play-feel pass): without this, the previous
    // character's Build Timeline rows bleed through into the fresh
    // character and the audit flags stale "Timeline has N Foo levels
    // but applied classes show 0" warnings. `Character.loadData({})`
    // already clears `pickedClasses`, so wiping history is now safe —
    // the next class-apply will dispatch `classes-changed` and let
    // app.js fabricate a fresh reconstruction from the new totals.
    if (typeof CharacterHistory !== "undefined") CharacterHistory.clear();
    if (typeof BuildTimeline !== "undefined") BuildTimeline.render();

    recalcAll();
    showNotification("New character sheet ready.");
  }

  // ============================================================
  // Notifications
  // ============================================================
  function showNotification(msg, isError = false) {
    let notif = $("#notification");
    if (!notif) {
      // Placement and stacking live in styles.css (#notification): above every
      // overlay, and left of the docked lookup panel, which covered it (report
      // rmwzcrxrx-j4i7). An inline `right` would beat the docked rule.
      notif = document.createElement("div");
      notif.id = "notification";
      notif.setAttribute("role", "status");
      document.body.appendChild(notif);
    }
    notif.style.background = isError ? "var(--danger)" : "var(--success)";
    notif.style.color = "white";
    notif.textContent = msg;
    notif.style.opacity = "1";
    setTimeout(() => (notif.style.opacity = "0"), 2500);
  }

  // Expose for the character-library modal (and any other late-loading
  // module). It needs the lazy-creation behavior — poking #notification
  // directly silently dropped messages before any showNotification call
  // had created the element. That's how the 2026-05-25 "moves are
  // silent on failure" symptom surfaced.
  window.App = window.App || {};
  window.App.showNotification = showNotification;

  // Expose the top-level (whole-character) collect/load pair so the
  // play-feel save-stability net can fixed-point-test the full blob.
  // These are the exact functions Save/Load drive, so the test exercises
  // the real serialization path, not a reconstruction. Read-only use.
  window.App.collectData = collectData;
  window.App.loadData = loadData;

  // ============================================================
  // Event wiring
  // ============================================================
  $("#btn-save").addEventListener("click", saveCharacter);
  $("#btn-export").addEventListener("click", exportCharacter);
  $("#btn-import").addEventListener("click", () => $("#file-import").click());
  $("#file-import").addEventListener("change", (e) => {
    if (e.target.files[0]) importCharacter(e.target.files[0]);
    e.target.value = "";
  });
  $("#btn-new").addEventListener("click", newCharacter);
  $("#btn-delete").addEventListener("click", deleteCharacter);
  $("#character-select").addEventListener("change", (e) => {
    if (e.target.value) loadCharacter(e.target.value);
  });
  $("#btn-add-spellcasting").addEventListener("click", () => Spells.addCaster("spellcasting"));
  $("#btn-add-psionics").addEventListener("click", () => Spells.addCaster("psionics"));
  $("#btn-add-maneuvers").addEventListener("click", () => Spells.addCaster("maneuvers"));
  $("#btn-add-invocations").addEventListener("click", () => Spells.addCaster("invocations"));
  $("#btn-add-epic").addEventListener("click", () => Spells.addCaster("epic"));
  $("#btn-add-binding").addEventListener("click", () => Spells.addCaster("binding"));
  $("#btn-add-shadowcaster").addEventListener("click", () => Spells.addCaster("shadowcaster"));
  $("#btn-add-sla").addEventListener("click", () => Spells.addCaster("sla"));
  $("#btn-add-psilike").addEventListener("click", () => Spells.addCaster("psilike"));
  $("#btn-add-companion").addEventListener("click", () => Companion.addCompanion());
  $("#btn-add-attack").addEventListener("click", () => Character.addAttack());
  // Rest (report rmsca08wf-1mwl) — heals per PHB Natural Healing and clears
  // every daily spell/power/maneuver expenditure. Lives in character.js so it
  // can reach the HP fields; Spells.restAll owns the caster half.
  $("#btn-rest")?.addEventListener("click", () => Character.restEightHours(false));
  $("#btn-rest-longterm")?.addEventListener("click", () => Character.restEightHours(true));
  // A blank row from "+ Add" goes to the end of the list, beside the button,
  // whatever sections the list has (feats.js#placeRow).
  $("#btn-add-feat").addEventListener("click", () => Feats.addFeat("", { atEnd: true }));
  $("#btn-add-special-ability").addEventListener("click",
    () => Feats.addSpecialAbility("", null, { atEnd: true }));
  // Named sections (report rmx3ywr4n-jgtx): a header at the end, ready to name.
  $("#btn-add-feat-section")?.addEventListener("click",
    () => Feats.addSection("feats-container", "", { focus: true }));
  $("#btn-add-special-section")?.addEventListener("click",
    () => Feats.addSection("special-abilities-container", "", { focus: true }));
  $("#btn-add-gear").addEventListener("click", () => Equipment.addGearRow());
  $("#btn-add-magic-item").addEventListener("click", () => Equipment.addMagicItem());
  $("#btn-add-custom-skill").addEventListener("click", () => Skills.addCustomSkill());

  // H2 (2026-05-16 play-feel pass): when the applied-class set
  // changes via class-picker, reconstruct CharacterHistory if it
  // hasn't been explicitly authored yet. Without this hook, history
  // stays null after applying classes to a fresh sheet — and the
  // history-aware audit checks (Phase 1) silently no-op. Guarded
  // against overwriting a user-curated Timeline: if any non-
  // reconstructed history row exists, we leave it alone and let the
  // Build Timeline view handle reconciliation drift via its own
  // audit warnings.
  // Reordering the Feats tab is display only (RQ4 deferral, 2026-11-26). An
  // automatic timeline places regular feats on the feat levels in the order it
  // is given, and that order used to be the list's, so dragging a feat moved it
  // to another level at the next class or bloodline change. Feats the previous
  // automatic timeline placed keep their levels (in that timeline's order); only
  // feats it never placed follow, in list order, into the slots that remain.
  function keepPlacedFeatOrder(names, history) {
    const placed = new Map();          // feat name -> [level, order seen]
    let n = 0;
    for (const row of (Array.isArray(history) ? history : [])) {
      for (const f of (row && row.feats_taken) || []) {
        if (!placed.has(f)) placed.set(f, [Number(row.level) || 0, n++]);
      }
    }
    const key = (f) => placed.get(f);
    const old = names.filter(f => placed.has(f))
      .sort((a, b) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1]);
    return old.concat(names.filter(f => !placed.has(f)));
  }

  function reconstructTimelineFromState() {
    if (typeof CharacterHistory === "undefined") return;
    if (typeof BuildTimeline === "undefined") return;
    const existing = CharacterHistory.get();
    // BuildTimeline edits delete the _reconstructed property (rather
    // than setting it to false), so absence of the flag = user-edited.
    const hasUserEdits = Array.isArray(existing) && existing.length > 0 &&
      existing.some(row => row && !row._reconstructed);
    if (hasUserEdits) {
      // User has touched the Timeline — render to surface drift
      // warnings but don't fabricate over their edits.
      BuildTimeline.render();
      return;
    }
    const pickedClasses = (typeof ClassPicker !== "undefined" &&
                typeof ClassPicker.getState === "function")
      ? ClassPicker.getState() : [];
    // Gestalt Side B — only when gestalt is on (getStateB is [] otherwise,
    // but gate explicitly so a toggled-off-with-B state doesn't leak).
    const pickedClassesB = (typeof ClassPicker !== "undefined" &&
                typeof ClassPicker.isGestalt === "function" &&
                ClassPicker.isGestalt() &&
                typeof ClassPicker.getStateB === "function")
      ? ClassPicker.getStateB() : [];
    if (!pickedClasses.length && !pickedClassesB.length) {
      // No classes — clear stale reconstruction.
      CharacterHistory.clear();
      BuildTimeline.render();
      return;
    }
    const tlFeats = collectFeatsForTimeline();
    const rebuilt = CharacterHistory.reconstructFromTotals(
      pickedClasses,
      keepPlacedFeatOrder(tlFeats.regular, existing),
      {
        pathfinderFeats: false,
        hitDieByClass: collectHitDiceFromDB(pickedClasses.concat(pickedClassesB)),
        grantsHitDie: ClassPicker.grantsHitDie,
        classesB: pickedClassesB,
        bonusFeats: tlFeats.bonus,
      },
    );
    CharacterHistory.set(rebuilt, { reconstructed: true });
    BuildTimeline.render();
  }
  // Bonus feats come from classes AND bloodlines; reconstruct an auto timeline
  // when either changes so grants land at their granting level (report
  // rmso7oje3). Curated timelines are respected inside the function.
  document.addEventListener("classes-changed", reconstructTimelineFromState);
  document.addEventListener("bloodline-changed", reconstructTimelineFromState);

  // Auto-recalc on any input change in relevant tabs.
  //
  // A KEYSTROKE in a text field recalculates once typing pauses, not on every
  // key (report rmwtpze6r-9rlz: a full recalc measured 74 ms on a built
  // character, 44 of them the audit widget and the feat prerequisite badges,
  // and it ran on every key, the character's name included). Only a trusted
  // event is deferred: code and tests that dispatch `input` to make the sheet
  // recalculate still get it at once, and a field's `change` (Enter, leaving
  // it) flushes a pending recalc, so nothing is left stale when the player
  // moves on. Numbers, selects and checkboxes recalc at once as before.
  const TYPING_RECALC_MS = 150;
  let typingRecalcTimer = null;
  function isTextEntry(el) {
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName !== "INPUT") return false;
    const t = (el.getAttribute("type") || "text").toLowerCase();
    return t === "text" || t === "search";
  }
  function flushTypingRecalc() {
    if (typingRecalcTimer === null) return;
    clearTimeout(typingRecalcTimer);
    typingRecalcTimer = null;
    recalcAll();
  }
  document.addEventListener("input", (e) => {
    const target = e.target;
    if (
      target.closest("#tab-character") ||
      target.closest("#tab-skills") ||
      target.closest("#tab-equipment") ||
      target.closest("#tab-spells") ||
      target.closest("#tab-class-features") ||
      // Feats now carry structured bonuses (Iron Will, Alertness, Skill
      // Focus, …) that feed skills/saves/AC — recalc when a feat changes.
      target.closest("#tab-feats") ||
      target.id === "char-level"
    ) {
      if (e.isTrusted && isTextEntry(target)) {
        clearTimeout(typingRecalcTimer);
        typingRecalcTimer = setTimeout(() => {
          typingRecalcTimer = null;
          recalcAll();
        }, TYPING_RECALC_MS);
      } else {
        recalcAll();
      }
    }
  });
  document.addEventListener("change", flushTypingRecalc);

  // Expose the full-recalc entry point so external pickers (template-,
  // trait-, …) can trigger a recalc after apply/remove. Several already call
  // `window.recalcAll` and were silently relying on their input-event
  // dispatch instead; this makes that path live (idempotent recalc).
  window.recalcAll = recalcAll;
  // Exposed for callers that change SEVERAL fields at once — today that is the
  // live bus's inbound writes, which cost one recalc per field otherwise.
  window.batchRecalc = batchRecalc;

  // Also recalc on change events (dropdowns, checkboxes)
  $("#char-size").addEventListener("change", recalcAll);
  // Nonability toggles — one per ability. Every downstream number (HP, Fort,
  // Concentration, carrying capacity) rides on the ability modifier, so this
  // has to drive a FULL recalc, not just a re-render of its own row.
  ["str", "dex", "con", "int", "wis", "cha"].forEach((ab) => {
    $(`#${ab}-nonability`)?.addEventListener("change", recalcAll);
  });
  $("#armor-worn").addEventListener("change", recalcAll);
  $("#shield-worn").addEventListener("change", recalcAll);
  $("#armor-touch-ac").addEventListener("change", recalcAll);
  $("#ignore-encumbrance")?.addEventListener("change", recalcAll);
  $("#shield-touch-ac").addEventListener("change", recalcAll);
  $("#rage-active").addEventListener("change", recalcAll);
  // Ability-to-AC dynamic list: add button, plus delegated change/remove
  // on the list (rows are created at runtime, so delegation is required).
  $("#add-ability-ac")?.addEventListener("click", () => {
    Character.addAbilityAcRow();
    recalcAll();
  });
  $("#ability-ac-list")?.addEventListener("change", recalcAll);
  $("#ability-ac-list")?.addEventListener("click", (e) => {
    const removeBtn = e.target.closest(".ability-ac-remove");
    if (removeBtn) {
      removeBtn.closest(".ability-ac-row")?.remove();
      recalcAll();
    }
  });
  document.addEventListener("change", (e) => {
    if (e.target.closest("#tab-equipment") || e.target.closest("#tab-spells")) recalcAll();
  });

  // ============================================================
  // Initialize
  // ============================================================
  // Keep the sticky tab bar parked directly under the sticky header.
  // `.tabs { top: var(--header-h) }` used to be a hardcoded 52px, which only
  // held while the header was exactly one row: when it wraps (narrow window,
  // or just more buttons than fit) the bar parked BEHIND the header and the
  // only way to change tabs was to scroll back to the very top. Measured
  // live so it survives any header height, at any width.
  (function trackHeaderHeight() {
    const header = $("header");
    if (!header) return;
    const tabs = $(".tabs");
    const apply = () => {
      // Unrounded: the header can land on a half pixel (153.5px at 520 wide),
      // and rounding up leaves a hairline gap between it and the tab bar that
      // scrolling content shows through.
      const h = header.getBoundingClientRect().height;
      if (h) document.documentElement.style.setProperty("--header-h", h + "px");
      // Everything pinned above the content: header + tab bar. The skills
      // table's sticky column headers park below BOTH, and had their own
      // hardcoded 96px with the same failure mode as the tab bar's 52px —
      // wrong the moment either one wraps.
      const t = tabs ? tabs.getBoundingClientRect().height : 0;
      if (h) document.documentElement.style.setProperty("--chrome-h", (h + t) + "px");
    };
    apply();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(apply);
      ro.observe(header);
      if (tabs) ro.observe(tabs);
    } else {
      window.addEventListener("resize", apply);   // pre-RO fallback
    }
  })();

  Skills.build(getAbilityMod);
  Equipment.buildMagicItemSlots();
  if (typeof Conditions !== "undefined") Conditions.build();
  if (typeof DefenseRiders !== "undefined") DefenseRiders.build();
  if (typeof CombatOptions !== "undefined") CombatOptions.build();
  if (typeof SoulmeldEffects !== "undefined") SoulmeldEffects.build();
  if (typeof Buffs !== "undefined") Buffs.build();
  if (typeof Senses !== "undefined") Senses.build();
  if (typeof Audit !== "undefined") Audit.build();
  if (typeof BuildTimeline !== "undefined") BuildTimeline.init();

  // One attack row is seeded (it's the sheet's primary action, and the
  // report named Feats / Special Abilities / Equipment specifically);
  // those three start empty behind their own "+ Add" buttons.
  Character.addAttack();
  Companion.loadData({});

  // Conditions-changed event → re-aggregate bonuses + recalc.
  document.addEventListener("conditions-changed", recalcAll);
  // Item-familiar-changed: skill bonuses / bonus slots / XP multiplier
  // can shift, so refresh every tab's recalcs.
  document.addEventListener("item-familiar-changed", recalcAll);
  // Bloodline-changed: selection / strength / character-level shifts can
  // change the auto-applied ability bumps, so re-aggregate + recalc.
  document.addEventListener("bloodline-changed", recalcAll);

  // Race-changed: applying / clearing a race (or a book-filter change that
  // moves it in/out of scope) changes its auto-applied skill bonuses, which
  // skills.js pulls from RacePicker.getActiveSkillBonuses on recalc.
  document.addEventListener("race-changed", recalcAll);

  // Initial population is async; fire-and-forget — recalcAll doesn't
  // depend on it. The dropdown will fill in once SaveBackend resolves
  // (server probe takes <50 ms typically).
  updateCharacterSelect();
  maybeOfferMigration();
  recalcAll();

  // Ctrl+S to save
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s") {
      e.preventDefault();
      saveCharacter();
    }
  });

  // Initial auto-expand
  setTimeout(autoExpandAll, 50);
})();
