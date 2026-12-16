// Výpočet wikiscore. Sdílí ho web (app.js) i kalibrační skript (scripts/calibrate.js),
// aby stupnice spočítaná nad celou populací a živý výpočet na webu dělaly přesně totéž.

// Váhy tří os — stejné jako datový koeficient v žebříčku cesi200.inspiruj.se
export const WEIGHTS = { languages: 0.20, records: 0.50, readers: 0.30 };
// Uvnitř osy „záznamy" mají katalogy a databáze přednost před prostým počtem údajů
export const RECORDS_MIX = { ids: 0.75, statements: 0.25 };

// Kolik let nejvýš může mít „žijící" člověk. Wikidata občas datum úmrtí nemají,
// takže člověk narozený v roce 1890 by jinak prošel jako žijící.
export const MAX_AGE = 110;
export const minBirthYear = (now = new Date()) => now.getUTCFullYear() - MAX_AGE;

// Logaritmická osa: hodnota na dně (lo) = 0, na stropu (hi) = 1, mimo rozsah se ořízne.
// Logaritmus proto, že rozdíl mezi 1 a 10 jazyky je stejně velký skok jako mezi 10 a 100.
export function axis(value, { lo, hi }) {
  const x = Math.log10(Math.max(0, value) + 1);
  const a = Math.log10(lo + 1), b = Math.log10(hi + 1);
  return Math.min(1, Math.max(0, (x - a) / (b - a)));
}

// m = { languages, ids, statements, views }, cal = obsah calibration.json
export function wikiscore(m, cal) {
  const A = cal.anchors;
  const languages = axis(m.languages, A.languages);
  const records = RECORDS_MIX.ids * axis(m.ids, A.ids) + RECORDS_MIX.statements * axis(m.statements, A.statements);
  const readers = axis(m.views, A.views);
  const total = WEIGHTS.languages * languages + WEIGHTS.records * records + WEIGHTS.readers * readers;
  return { score: Math.max(1, Math.round(100 * total)), languages, records, readers };
}

// Kolik procent populace má nižší wikiscore (z tabulky v calibration.json)
export const shareBelow = (score, cal) => cal.below[Math.min(100, Math.max(0, score))];

/* ---------- čtenost ---------- */

// 24 celých měsíců končících minulým měsícem — běžící měsíc by API vrátilo neúplný
export function viewsMonths(now = new Date()) {
  const months = [];
  for (let k = 24; k >= 1; k--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1));
    months.push(d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, "0"));
  }
  return months; // ["202412", …, "202611"]
}

// Čtenost bez botů (agent „user") na české Wikipedii, měsíční součty.
// Konec rozsahu musí být POSLEDNÍ den měsíce: s koncem „…01" API vrátí poslední měsíc
// jen za jeden den (Jágr 11/2026: 234 místo 6 813 zobrazení).
export function viewsUrl(csTitle, months) {
  const last = months[months.length - 1];
  const lastDay = new Date(Date.UTC(+last.slice(0, 4), +last.slice(4), 0)).getUTCDate();
  return "https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/cs.wikipedia/all-access/user/"
    + encodeURIComponent(csTitle) + "/monthly/" + months[0] + "01/" + last + lastDay;
}

// Z odpovědi API udělá řadu 24 čísel. Chybějící měsíc (článek ještě neexistoval,
// nebo ho nikdo nečetl) je nula — medián je pak opravdu za celé dva roky.
export function viewsSeries(items, months) {
  const byMonth = {};
  for (const it of items || []) byMonth[String(it.timestamp).slice(0, 6)] = it.views || 0;
  return months.map(m => byMonth[m] || 0);
}

export function median(values) {
  const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  if (!s.length) return 0;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}
