// shair-retrieval.js — the Sha'ir's spell retrieval, computed (report
// rmtuongi1-kuiy; Ryan, 2026-11-19: "automating the calculations for the
// diplomacy DC, with formulas for the retrieval times", and no dice rolls).
//
// Dragon Compendium Vol. I, the sha'ir (pp. 57-59): the gen fetches each spell,
// and "the sha'ir must succeed at a DC 20 Diplomacy check", modified by
//   +1 per sha'ir level
//   +2 if the spell is in the Spells Known category (arcane only)
//   -2 per level of the desired spell
//   -6 if the spell is an unknown divine spell
//   -1 per increase in level caused by the use of a metamagic feat
//   -2 per attempt after a failed check the gen makes to retrieve the same
//      spell in the same day
// Search time: known arcane "1d4 + the spell level" rounds; unknown arcane
// "1d6 minutes + 1 minute per spell level"; divine, known or not, "1d6 hours +
// 1 hour per spell level". A failure by 5 or more detains the gen "an
// additional 1d4 minutes". A retrieved spell lasts "1 hour per sha'ir level".
//
// So the panel shows, per spell level and per kind of spell, the TOTAL
// modifier and the d20 roll that succeeds, plus the time as a formula. The
// dice stay with the player. A skill check has no automatic failure on a 1,
// so a need of 1 or less reads "any roll".
const ShairRetrieval = (function () {
  'use strict';

  const DC = 20;
  const KINDS = [
    { key: 'ka', label: 'Known arcane', mod: 2,  time: (l) => `1d4+${l} rounds` },
    { key: 'ua', label: 'Unknown arcane', mod: 0, time: (l) => `1d6+${l} min` },
    { key: 'kd', label: 'Known divine', mod: 0,  time: (l) => `1d6+${l} hours` },
    { key: 'ud', label: 'Unknown divine', mod: -6, time: (l) => `1d6+${l} hours` },
  ];

  const isShair = (s) => /^sha['’]?ir\b/i.test(String(s || '').trim());
  const int = (v) => parseInt(v, 10) || 0;
  const sign = (n) => (n >= 0 ? `+${n}` : String(n));

  function shairLevel() {
    const CP = window.ClassPicker;
    if (!CP || !CP.getState) return 0;
    // getClasses: the Sha'ir's CLASS level across both gestalt sides (getState is
    // Side A's entries only, the fallback for an older ClassPicker).
    const rows = typeof CP.getClasses === 'function' ? CP.getClasses() : CP.getState();
    return rows.filter((e) => isShair(e.className))
      .reduce((n, e) => n + (Number(e.level) || 0), 0);
  }

  // The Skills tab's own Diplomacy total — one computation, not two.
  function diplomacyTotal() {
    const row = Array.from(document.querySelectorAll(
      '#skills-body-left tr, #skills-body-right tr'))
      .find((r) => (r.querySelector('.skill-name')?.textContent || '').trim() === 'Diplomacy');
    return row ? int(row.querySelector('.skill-total')?.textContent) : 0;
  }

  function shairPanels() {
    return Array.from(document.querySelectorAll('[data-caster-type="spellcasting"]'))
      .filter((p) => isShair(p.querySelector('.caster-notes')?.value));
  }

  // Spell levels this panel can reach (a per-day box with a number in it).
  function reachableLevels(panel) {
    const out = [];
    panel.querySelectorAll('.sc-per-day').forEach((el) => {
      if (String(el.value).trim() !== '') out.push(int(el.dataset.lvl));
    });
    return out.sort((a, b) => a - b);
  }

  function ensureHost(panel) {
    let host = panel.querySelector('.shair-retrieval');
    if (host) return host;
    const saved = panel._casterData || {};
    host = document.createElement('details');
    host.className = 'shair-retrieval';
    host.innerHTML =
      '<summary>Spell retrieval (gen)</summary>' +
      '<div class="shr-knobs">' +
      '<div class="field field-sm"><label title="Levels added by metamagic feats: -1 each">Metamagic +lvl</label>' +
      `<input type="number" class="shr-mm" min="0" value="${int(saved.shairMetamagic)}"></div>` +
      '<div class="field field-sm"><label title="Failed attempts at THIS spell today: -2 each. Cleared by a night\'s rest.">Failed today</label>' +
      `<input type="number" class="shr-failed" min="0" value="${int(saved.shairFailed)}"></div>` +
      '</div>' +
      '<div class="shr-head"></div>' +
      '<div class="table-scroll"><table class="shr-table"><thead></thead><tbody></tbody></table></div>' +
      '<div class="shr-foot"></div>';
    const anchor = panel.querySelector('.sc-focus-note') || panel.querySelector('.spell-slots-table');
    const parent = anchor && anchor.closest('.table-scroll') ? anchor.closest('.table-scroll') : anchor;
    if (parent && parent.parentNode) parent.parentNode.insertBefore(host, parent.nextSibling);
    else panel.appendChild(host);
    host.querySelectorAll('input').forEach((i) => i.addEventListener('input', () => render(panel)));
    return host;
  }

  function render(panel) {
    const host = ensureHost(panel);
    const lvl = shairLevel();
    const dip = diplomacyTotal();
    const mm = Math.max(0, int(host.querySelector('.shr-mm')?.value));
    const failed = Math.max(0, int(host.querySelector('.shr-failed')?.value));
    const base = dip + lvl - mm - 2 * failed;
    host.querySelector('.shr-head').textContent =
      `DC ${DC} Diplomacy: your Diplomacy ${sign(dip)}, sha'ir level ${sign(lvl)}` +
      (mm ? `, metamagic ${sign(-mm)}` : '') +
      (failed ? `, ${failed} failed ${failed === 1 ? 'try' : 'tries'} today ${sign(-2 * failed)}` : '') +
      ', then -2 per spell level.';
    host.querySelector('thead').innerHTML =
      '<tr><th>Lvl</th>' + KINDS.map((k) => `<th>${k.label}</th>`).join('') + '</tr>';
    const levels = reachableLevels(panel);
    host.querySelector('tbody').innerHTML = levels.map((l) => {
      const cells = KINDS.map((k) => {
        const mod = base + k.mod - 2 * l;
        const need = DC - mod;
        const roll = need <= 1 ? 'any roll' : need > 20 ? 'can\'t succeed' : `d20 ≥ ${need}`;
        const cls = need > 20 ? ' shr-impossible' : '';
        return `<td class="shr-cell${cls}"><b>${sign(mod)}</b> · ${roll}` +
               `<div class="shr-time">${k.time(l)}</div></td>`;
      }).join('');
      return `<tr><td>${l}</td>${cells}</tr>`;
    }).join('');
    host.querySelector('.shr-foot').textContent =
      `Failing by 5 or more detains the gen 1d4 more minutes. A retrieved spell lasts ` +
      `${lvl} hour${lvl === 1 ? '' : 's'} (1 per sha'ir level). Unknown arcane spells must ` +
      `first be identified with Spellcraft; divine spells come only from the Air, Chaos, ` +
      `Earth, Fire, Knowledge, Law, Luck, Sun and Water domains.`;
  }

  // Called from Spells.recalc, so a Diplomacy rank, a Charisma change or a
  // level-up reaches the table in the same pass.
  function refresh() {
    shairPanels().forEach(render);
  }

  // A night's rest is a new day: no failed attempts yet.
  function rest() {
    document.querySelectorAll('.shair-retrieval .shr-failed').forEach((el) => { el.value = 0; });
    refresh();
  }

  return { refresh, rest };
})();

if (typeof window !== 'undefined') window.ShairRetrieval = ShairRetrieval;
