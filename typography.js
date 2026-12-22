// typography.js — the DB's typography canon, mirrored for the sheet (2026-12-21).
//
// The DB folds en dashes / minus signs to a hyphen and curly quotes to straight ones
// (DB project: databases/manual/canonical_fields.py, TYPOGRAPHY_CANON; Ryan: "they're
// semantically identical for our purposes"). Entry names fold too, so a save made against an
// older DB can hold the printed form ("Lolth’s Boon") while the DB now holds "Lolth's Boon".
// DB.query therefore folds every bound string before it binds (foldQuery below).
//
// OLDER BLOBS: a newer sheet can meet an older DB (a DB copied by hand lags the code). So when
// folding changed a parameter and the folded query returned nothing, the query is retried as
// given. That fallback is for a blob, never a second canon: the DB holds one form.
//
// The TABLE must equal TYPOGRAPHY_CANON exactly; tests/test_pickers.js compares the two when the
// DB project sits beside the sheet. Keep it 1:1 (one character to one character), like the DB's.
(function (root) {
  const TABLE = {
    '\u2010': '-',   // HYPHEN
    '\u2011': '-',   // NON-BREAKING HYPHEN
    '\u2012': '-',   // FIGURE DASH
    '\u2013': '-',   // EN DASH
    '\u2212': '-',   // MINUS SIGN
    '\ufe63': '-',   // SMALL HYPHEN-MINUS
    '\uff0d': '-',   // FULLWIDTH HYPHEN-MINUS
    '\u2018': "'",   // LEFT SINGLE QUOTATION MARK
    '\u2019': "'",   // RIGHT SINGLE QUOTATION MARK
    '\u201b': "'",   // SINGLE HIGH-REVERSED-9 QUOTATION MARK
    '\u201c': '"',   // LEFT DOUBLE QUOTATION MARK
    '\u201d': '"',   // RIGHT DOUBLE QUOTATION MARK
    '\u201f': '"',   // DOUBLE HIGH-REVERSED-9 QUOTATION MARK
    '\u2032': "'",   // PRIME (feet)
    '\u00b4': "'",   // ACUTE ACCENT (the text layer's stand-in for the prime)
    '\u2033': '"',   // DOUBLE PRIME (inches)
    '\u02dd': '"',   // DOUBLE ACUTE ACCENT (stand-in for the double prime)
  };
  const RX = new RegExp('[' + Object.keys(TABLE).join('') + ']', 'g');

  function fold(s) {
    return typeof s === 'string' ? s.replace(RX, (c) => TABLE[c]) : s;
  }

  // Positional ([a, b]) and named ({':n': a}) parameters alike; anything else unchanged.
  function foldParams(params) {
    if (Array.isArray(params)) return params.map(fold);
    if (params && typeof params === 'object') {
      const out = {};
      for (const k of Object.keys(params)) out[k] = fold(params[k]);
      return out;
    }
    return params;
  }

  // run(sql, params) -> rows. Folded first; as given only when folding changed something and the
  // folded query found nothing (an older blob still holding the printed form).
  function foldQuery(run, sql, params) {
    const folded = foldParams(params);
    const rows = run(sql, folded);
    if (rows.length || JSON.stringify(folded) === JSON.stringify(params)) return rows;
    return run(sql, params);
  }

  const api = { TABLE, fold, foldParams, foldQuery };
  root.Typography = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
