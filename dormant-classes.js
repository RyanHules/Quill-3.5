// dormant-classes.js — the control for a dormant class, on its chip in the class list.
//
// Report r-ss-recall-cf (filed 2026-09-08 during the Savage Species walk): Emancipated
// Spawn's Recall Class Features "cannot be modelled yet", because the sheet had no way
// for a character to LOSE class features. Ryan's ruling (2026-12-18), "Dormant classes":
// a per-class dormant state, where the levels are kept but kept out of ECL, BAB, saves,
// HP, skills and features; a "features recalled" toggle wakes one class's features;
// Rediscovery wakes all.
//
// class-picker.js is the MODEL (the flags, which readers see a dormant class, sleeping
// and waking: see the comment at its sideArray). This module is only the chip's tags.
// Nothing here is saved; the chip list is redrawn from the model on every change and
// load, and these tags with it.
//
// Every tag is a span with role=button, so the chip's × stays its only <button> (the
// suites click a chip's first button to remove the class). No tag carries an id or a
// data-* attribute, so a character with no dormant class keeps the exact DOM it had.

const DormantClasses = (function () {
  'use strict';

  function CP() { return (typeof window !== 'undefined' && window.ClassPicker) || null; }

  // Not `.mc-chip-tag`: that class means "a Class Features customization on this class"
  // (the playfeel ACF specs count them, custom-class.js rewrites them). `.mc-dorm-tag` is
  // drawn the same (styles.css).
  function actionTag(cls, text, title, onClick) {
    const t = document.createElement('span');
    t.className = `mc-dorm-tag mc-chip-action ${cls}`;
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

  function report(res) {
    if (res && res.ok) return;
    const msg = (res && res.error) || 'Could not change the class.';
    if (window.App && typeof App.showNotification === 'function') App.showNotification(msg, true);
    else console.warn('[dormant-classes]', msg);
  }

  // class-picker's renderChipRow calls this for every chip.
  function decorateChip(chip, entry, side) {
    const cp = CP();
    if (!chip || !entry || !cp || typeof cp.setDormant !== 'function') return;
    const name = entry.className;
    const label = `${name} ${entry.level}`;
    if (!entry.dormant) {
      // A creature's Hit Dice (racial HD, a monster class) cannot be set aside.
      if (typeof cp.whyNotDormant === 'function' && cp.whyNotDormant(entry)) return;
      chip.appendChild(actionTag('mc-chip-dormancy', '☾',
        `Make ${label} dormant: keep its levels, and count none of them (character ` +
        'level, BAB, saves, hit points, skills, class features). For a character who ' +
        'has lost a class\'s features, as a freed spawn has (Savage Species p.75).',
        () => report(cp.setDormant(name, true, side))));
      return;
    }
    chip.classList.add('mc-chip-dormant');
    chip.appendChild(actionTag('mc-chip-dormant-tag', 'dormant ☾',
      `${label} is dormant: its levels count toward nothing, and its features are ` +
      (entry.recalled ? 'recalled (in use, at its level).' : 'not in use.') +
      ' Its Special Abilities rows and Spells tab are kept as they stand. Click to wake ' +
      'it: every level and benefit counts again (e.g. Rediscovery, Savage Species p.76).',
      () => report(cp.setDormant(name, false, side))));
    // A custom class has no class features to recall.
    if (entry.custom) return;
    chip.appendChild(entry.recalled
      ? actionTag('mc-chip-recalled', 'features recalled ✓',
        `${name}'s class features are in use, as a ${label}'s; its levels still count ` +
        'toward nothing else. Click to set the features aside again.',
        () => report(cp.setRecalled(name, false, side)))
      : actionTag('mc-chip-recall', 'recall features',
        `Use ${name}'s class features again, as a ${label}'s, while its levels still ` +
        'count toward nothing else (e.g. Recall Class Features, Savage Species p.76).',
        () => report(cp.setRecalled(name, true, side))));
  }

  return { decorateChip };
})();
if (typeof window !== 'undefined') window.DormantClasses = DormantClasses;
