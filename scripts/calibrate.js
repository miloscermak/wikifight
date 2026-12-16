// Kalibrace stupnice wikiscore.
//
// Stáhne celou populaci (žijící občané ČR s článkem na české Wikipedii), u ní zjistí počet
// jazyků Wikipedie, identifikátorů a údajů, u velkého náhodného vzorku a u nejznámějších i čtenost.
// Z toho určí dno a strop každé osy a tabulku „kolik procent lidí má nižší skóre".
// Výsledek: public/calibration.json. Web sám nic nekalibruje, jen čte tenhle soubor.
//
// Spuštění: npm run calibrate   (Node 18+, bez závislostí; trvá pár minut)
// Čtenost se ukládá do .calibrate-cache.json (gitignored), takže opakované spuštění je rychlé.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { wikiscore, minBirthYear, viewsMonths, viewsUrl, viewsSeries, median, WEIGHTS, RECORDS_MIX } from "../public/score.js";

const ROOT = new URL("..", import.meta.url).pathname;
const OUT = ROOT + "public/calibration.json";
const CACHE = ROOT + ".calibrate-cache.json";

// Kontakt v User-Agentu chce Wikimedia; bez e-mailu, jen odkaz na repo (lze přepsat proměnnou)
const UA = `wikifight-calibrate/1.0 (${process.env.UA_CONTACT || "https://github.com/miloscermak/wikifight"})`;
const SAMPLE = 2500;        // náhodný vzorek pro tabulku percentilů
const TOP_PER_AXIS = 250;   // nejvyšší podle každé osy — aby strop čtenosti i žebříček seděly
const CONCURRENCY = 4;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// POST, ne GET: dávka 400 QID se do adresy nevejde (HTTP 431). Tady v Node na CORS nezáleží;
// web v prohlížeči posílá jen pár QID a zůstává u prostého GET.
async function sparql(query) {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch("https://query.wikidata.org/sparql", {
      method: "POST",
      headers: { "User-Agent": UA, Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ query, format: "json" }),
    });
    if (r.ok) return (await r.json()).results.bindings;
    if (attempt >= 5) throw new Error("SPARQL " + r.status);
    log("SPARQL", r.status, "— zkusím znovu");
    await sleep(r.status === 429 ? 15000 * attempt : 5000 * attempt);
  }
}

/* ---------- 1. populace ---------- */
async function population() {
  const rows = await sparql(`SELECT ?p ?ids ?st ?born ?cs WHERE {
  ?p wdt:P27 wd:Q213 ; wdt:P31 wd:Q5 .
  ?cs schema:about ?p ; schema:isPartOf <https://cs.wikipedia.org/> .
  FILTER NOT EXISTS { ?p wdt:P570 [] }
  ?p wikibase:identifiers ?ids ; wikibase:statements ?st .
  OPTIONAL { ?p wdt:P569 ?born }
}`);
  // člověk s víc daty narození vrátí víc řádků → deduplikace podle QID (bere se nejmladší datum)
  const byQ = new Map();
  for (const b of rows) {
    const qid = b.p.value.split("/").pop();
    const year = b.born ? parseInt(b.born.value.slice(0, 4), 10) : null;
    const prev = byQ.get(qid);
    if (!prev) byQ.set(qid, { qid, ids: +b.ids.value, statements: +b.st.value, born: year,
      cs: decodeURIComponent(b.cs.value.split("/wiki/").pop()) });
    else if (year && (!prev.born || year > prev.born)) prev.born = year;
  }
  const minYear = minBirthYear();
  return [...byQ.values()].filter(p => !p.born || p.born >= minYear);
}

/* ---------- 2. počet jazykových verzí Wikipedie ---------- */
async function addLanguages(people) {
  const byQ = new Map(people.map(p => [p.qid, p]));
  for (const p of people) p.languages = 0;
  for (let i = 0; i < people.length; i += 400) {
    const batch = people.slice(i, i + 400);
    // Filtr přes adresu webu, ne přes wikibase:wikiGroup — ten nutí Wikidata projít
    // nejdřív všechny články všech Wikipedií a dotaz spadne na timeout
    const rows = await sparql(`SELECT ?p (COUNT(?wp) AS ?n) WHERE {
  VALUES ?p { ${batch.map(p => "wd:" + p.qid).join(" ")} }
  ?wp schema:about ?p ; schema:isPartOf ?site .
  FILTER(STRENDS(STR(?site), ".wikipedia.org/"))
} GROUP BY ?p`);
    for (const b of rows) byQ.get(b.p.value.split("/").pop()).languages = +b.n.value;
    if (i % 4000 === 0) log("jazyky", i + batch.length, "/", people.length);
  }
}

/* ---------- 3. kandidáti na nejvyšší čtenost z měsíčních top 1000 ---------- */
async function topListTitles(months) {
  const titles = new Set();
  for (const m of months) {
    const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/cs.wikipedia/all-access/${m.slice(0, 4)}/${m.slice(4)}/all-days`;
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (!r.ok) { log("top list", m, r.status); continue; }
    for (const a of (await r.json()).items[0].articles) titles.add(a.article);
    await sleep(200);
  }
  return titles;
}

/* ---------- 4. čtenost (s cache a opakováním; výpadek ≠ nula) ---------- */
async function fetchViews(people, months) {
  const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
  // klíčem je celá adresa dotazu — změna rozsahu nebo agenta cache sama zneplatní
  const key = p => viewsUrl(p.cs, months);
  const todo = people.filter(p => !(key(p) in cache));
  log("čtenost: v cache", people.length - todo.length, "zbývá stáhnout", todo.length);
  let done = 0, failed = 0;
  async function one(p) {
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const r = await fetch(viewsUrl(p.cs, months), { headers: { "User-Agent": UA } });
        if (r.status === 404) { cache[key(p)] = viewsSeries([], months); return; }   // opravdu nula
        if (r.ok) { cache[key(p)] = viewsSeries((await r.json()).items, months); return; }
        if (r.status !== 429 && r.status < 500) break;
      } catch (e) { /* síť — zkusit znovu */ }
      await sleep(1000 * 2 ** attempt);
    }
    failed++;
  }
  const queue = [...todo];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      await one(queue.shift());
      if (++done % 250 === 0) { log("čtenost", done, "/", todo.length); writeFileSync(CACHE, JSON.stringify(cache)); }
      await sleep(60);
    }
  }));
  writeFileSync(CACHE, JSON.stringify(cache));
  if (failed) log("POZOR: čtenost se nepodařilo stáhnout u", failed, "lidí — nepočítají se");
  for (const p of people) {
    const series = cache[key(p)];
    if (series) { p.views = median(series); p.peak = Math.max(...series); }
  }
}

/* ---------- 5. jména pro žebříček a dokumentaci ---------- */
async function addLabels(people) {
  const byQ = new Map(people.map(p => [p.qid, p]));
  for (let i = 0; i < people.length; i += 150) {
    const rows = await sparql(`SELECT ?p ?pLabel ?pDescription WHERE {
  VALUES ?p { ${people.slice(i, i + 150).map(p => "wd:" + p.qid).join(" ")} }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "cs,mul,en". }
}`);
    for (const b of rows) {
      const p = byQ.get(b.p.value.split("/").pop());
      p.name = b.pLabel?.value || p.qid;
      p.desc = b.pDescription?.value || "";
    }
  }
}

// deterministický náhodný vzorek (stejné semínko → stejný vzorek, výsledek jde zopakovat)
function seededSample(arr, n, seed = 20261216) {
  let s = seed;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}
const quantile = (vals, q) => { const s = [...vals].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const argmax = (arr, k) => arr.reduce((best, p) => (p[k] > best[k] ? p : best));

/* ---------- hlavní běh ---------- */
const months = viewsMonths();
log("populace…");
const people = await population();
log("populace:", people.length, "lidí");
await addLanguages(people);

const sample = seededSample(people, SAMPLE);
const topBy = k => [...people].sort((a, b) => b[k] - a[k]).slice(0, TOP_PER_AXIS);
const topTitles = await topListTitles(months);
const fromTopLists = people.filter(p => topTitles.has(p.cs));
log("z měsíčních top 1000:", fromTopLists.length, "lidí");
const measured = [...new Map([...sample, ...topBy("languages"), ...topBy("ids"), ...topBy("statements"), ...fromTopLists]
  .map(p => [p.qid, p])).values()];
await fetchViews(measured, months);
const withViews = measured.filter(p => p.views !== undefined);

// Dno = 1. percentil populace (typický „nejmenší" člověk s článkem), strop = maximum mezi žijícími Čechy
const anchor = (vals, hi) => ({ lo: quantile(vals, 0.01), hi });
const holders = {};
const anchors = {};
for (const k of ["languages", "ids", "statements"]) {
  const top = argmax(people, k);
  anchors[k] = anchor(people.map(p => p[k]), top[k]);
  holders[k] = top;
}
const topViews = argmax(withViews, "views");
anchors.views = anchor(sample.filter(p => p.views !== undefined).map(p => p.views), topViews.views);
holders.views = topViews;

const cal = { anchors };
for (const p of withViews) p.score = wikiscore(p, cal).score;

// below[s] = podíl lidí ze vzorku se skóre nižším než s (v procentech, na desetiny)
const sampleScores = sample.filter(p => p.score !== undefined).map(p => p.score);
const below = Array.from({ length: 101 }, (_, s) => Math.round(1000 * sampleScores.filter(x => x < s).length / sampleScores.length) / 10);

const top = [...withViews].sort((a, b) => b.score - a.score || b.views - a.views).slice(0, 30);
await addLabels([...top, ...Object.values(holders)]);

const result = {
  generated: new Date().toISOString().slice(0, 10),
  population: people.length,
  sample: sampleScores.length,
  months: [months[0], months[23]],
  weights: WEIGHTS,
  recordsMix: RECORDS_MIX,
  anchors,
  // kdo drží strop jednotlivých os (pro vysvětlivky na webu)
  ceilings: Object.fromEntries(Object.entries(holders).map(([k, p]) => [k, { qid: p.qid, name: p.name, value: p[k] }])),
  medianScore: quantile(sampleScores, 0.5),
  below,
  top: top.map(p => ({ qid: p.qid, name: p.name, desc: p.desc, score: p.score })),
};
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");

log("hotovo →", OUT);
console.log("kotvy:", JSON.stringify(anchors));
console.log("stropy:", Object.entries(result.ceilings).map(([k, c]) => `${k}=${c.value} (${c.name})`).join(", "));
console.log("medián skóre ve vzorku:", result.medianScore, " | podíl pod 50:", below[50], "% | pod 80:", below[80], "%");
console.log("top 15:", result.top.slice(0, 15).map(p => `${p.name} ${p.score}`).join(", "));
