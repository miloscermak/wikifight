import { wikiscore, shareBelow, viewsMonths, viewsUrl, viewsSeries, median, minBirthYear } from "./score.js";

const $ = s => document.querySelector(s);
const API = "https://www.wikidata.org/w/api.php";
const WDQS = "https://query.wikidata.org/sparql";
const MONTHS = viewsMonths();
// fulltext jen mezi žijícími lidmi s českým občanstvím (stačí i samotné příjmení, bez diakritiky)
const LIVING_CZECH = "haswbstatement:P31=Q5 haswbstatement:P27=Q213 -haswbstatement:P570";

// Ukázkové souboje pro první návštěvu a workshopy
const EXAMPLES = [
  ["Miloš Zeman", "Andrej Babiš"],
  ["Jaromír Jágr", "Pavel Nedvěd"],
  ["Helena Vondráčková", "Lucie Bílá"],
  ["Ester Ledecká", "Martina Sáblíková"],
];

const CAL = await (await fetch("calibration.json")).json();
const people = {};     // qid → údaje z Wikidat
const viewsCache = {}; // qid → čtenost

/* ================= síť ================= */

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
// SPARQL jako prostý GET bez vlastních hlaviček — jinak by prohlížeč posílal CORS preflight
const sparql = async q => (await getJSON(WDQS + "?format=json&query=" + encodeURIComponent(q))).results.bindings;

async function fulltext(name, filter) {
  const u = API + "?action=query&list=search&format=json&origin=*&srlimit=12&srprop=&srsearch=" + encodeURIComponent(name + " " + filter);
  return ((await getJSON(u)).query?.search || []).map(s => s.title);
}
// prefixové hledání v popiscích — najde i rozepsané jméno („Miloš Ze")
async function prefix(name) {
  const u = API + "?action=wbsearchentities&format=json&origin=*&language=cs&uselang=cs&type=item&limit=12&search=" + encodeURIComponent(name);
  return ((await getJSON(u)).search || []).map(h => h.id);
}

// Údaje o lidech jedním dotazem: počty pro výpočet + vše, co je potřeba k ověření „žijící Čech s článkem"
async function loadPeople(qids) {
  const values = qids.map(q => "wd:" + q).join(" ");
  const rows = await sparql(`SELECT ?p ?pLabel ?pDescription ?ids ?st ?cs ?born ?died ?czech ?human ?langs WHERE {
  VALUES ?p { ${values} }
  ?p wikibase:identifiers ?ids ; wikibase:statements ?st .
  OPTIONAL { ?cs schema:about ?p ; schema:isPartOf <https://cs.wikipedia.org/> . }
  OPTIONAL { ?p wdt:P569 ?born . }
  OPTIONAL { ?p wdt:P570 ?died . }
  BIND(EXISTS { ?p wdt:P27 wd:Q213 } AS ?czech)
  BIND(EXISTS { ?p wdt:P31 wd:Q5 } AS ?human)
  OPTIONAL { SELECT ?p (COUNT(?wp) AS ?langs) WHERE {
    VALUES ?p { ${values} }
    ?wp schema:about ?p ; schema:isPartOf ?site .
    FILTER(STRENDS(STR(?site), ".wikipedia.org/"))   # stejně jako v kalibraci
  } GROUP BY ?p }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "cs,mul,en". }
}`);
  // člověk s víc daty narození vrátí víc řádků → sloučit podle QID
  const out = {};
  for (const b of rows) {
    const qid = b.p.value.split("/").pop();
    const year = b.born ? parseInt(b.born.value.slice(0, 4), 10) : null;
    const p = out[qid] ||= {
      qid,
      name: b.pLabel?.value || qid,
      desc: b.pDescription?.value || "",
      ids: +b.ids.value,
      statements: +b.st.value,
      languages: +(b.langs?.value || 0),
      cs: b.cs ? decodeURIComponent(b.cs.value.split("/wiki/").pop()) : null,
      born: null, dead: false,
      czech: b.czech?.value === "true",
      human: b.human?.value === "true",
    };
    if (year && (!p.born || year > p.born)) p.born = year;
    if (b.died) p.dead = true;
  }
  Object.assign(people, out);
  return Object.values(out);
}

// Proč člověk nejde změřit (null = jde)
function whyNot(p) {
  if (!p.human) return "není ve Wikidatech vedený jako člověk";
  if (p.dead) return "už nežije";
  if (p.born && p.born < minBirthYear()) return `(nar. ${p.born}) nejspíš už nežije, jen to ve Wikidatech chybí`;
  if (!p.czech) return "nemá podle Wikidat české občanství";
  if (!p.cs) return "nemá článek na české Wikipedii";
  return null;
}

const norm = s => (s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
// celé jméno i samotné příjmení jsou stejně dobrá shoda
function matchScore(label, query) {
  const n = norm(label), q = norm(query);
  if (n === q || n.endsWith(" " + q)) return 2;
  if ((" " + n + " ").includes(" " + q + " ")) return 1;
  return 0;
}
// Mezi stejně dobrými shodami vede známější. Čtenost ještě nemáme, tak bereme předběžné
// skóre z jazyků a záznamů — samotné jazyky by na „Svěrák" vybraly Jana místo Zdeňka.
const preScore = p => wikiscore({ languages: p.languages, ids: p.ids, statements: p.statements, views: 0 }, CAL).score;
const byRelevance = query => (a, b) =>
  matchScore(b.name, query) - matchScore(a.name, query) || preScore(b) - preScore(a) || b.languages - a.languages;

// Najde nositele jména: ok = dají se změřit, rejected = nedají (zemřelí, cizinci, bez článku).
// Hledá se i mezi všemi lidmi, abychom uměli říct „Karel Gott už nežije" místo tichého
// spočítání žijícího jmenovce.
async function findCandidates(name) {
  const found = await Promise.allSettled([fulltext(name, LIVING_CZECH), prefix(name), fulltext(name, "haswbstatement:P31=Q5")]);
  if (found.every(f => f.status === "rejected")) throw found[0].reason;
  const ids = [...new Set(found.flatMap(f => f.status === "fulfilled" ? f.value : []))].slice(0, 36);
  const humans = ids.length ? (await loadPeople(ids)).filter(p => p.human).sort(byRelevance(name)) : [];
  return { ok: humans.filter(p => !whyNot(p)), rejected: humans.filter(p => whyNot(p)) };
}

const describe = p => p.name + (p.desc ? ` (${p.desc})` : "");

// Koho změřit: { pick, others, note } nebo { error, others }
function choose(name, { ok, rejected }) {
  const exact = p => norm(p.name) === norm(name);
  // zadané celé jméno patří někomu, kdo neprojde — žádné nahrazování jmenovcem.
  // Jen u víceslovného jména: samotné „Zeman" má ve Wikidatech i položku bez křestního jména.
  const fullName = norm(name).includes(" ");
  if (!ok.length || (fullName && rejected.some(exact) && !ok.some(exact)))
    return { error: notFoundMessage(name, rejected), others: ok.slice(0, 8) };
  const pick = ok[0];
  // známější nositel stejného jména, který neprošel (třeba „Gott" → Karel Gott)
  const famous = rejected.find(p => matchScore(p.name, name) === 2 && p.languages > pick.languages);
  return { pick, others: ok.slice(1, 9), note: famous ? `${describe(famous)} ${whyNot(famous)}, proto se nepočítá.` : "" };
}

function notFoundMessage(name, rejected) {
  // ze shodných jmen ten nejznámější: „Messi" má být Lionel, ne brazilský jmenovec s popiskem „Messi"
  const famousOf = list => list.sort((a, b) => b.languages - a.languages)[0];
  const best = famousOf(rejected.filter(p => matchScore(p.name, name) === 2))
    || famousOf(rejected.filter(p => matchScore(p.name, name) === 1));
  if (!best) return `„${name}“ mezi žijícími Čechy s článkem na Wikipedii nevidím. Zkus celé jméno.`;
  return `${describe(best)} ${whyNot(best)}. Wikifight měří jen žijící Čechy s článkem na české Wikipedii.`;
}

/* ================= čtenost a skóre ================= */

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 404 = článek opravdu nikdo nečetl; 429/5xx/síť = výpadek, který se nesmí tvářit jako nula
async function loadViews(p) {
  if (viewsCache[p.qid]) return viewsCache[p.qid];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(viewsUrl(p.cs, MONTHS));
      if (r.status === 404) return (viewsCache[p.qid] = pack(viewsSeries([], MONTHS)));
      if (r.ok) return (viewsCache[p.qid] = pack(viewsSeries((await r.json()).items, MONTHS)));
    } catch (e) { /* síť — zkusit znovu */ }
    await sleep(1500 * (attempt + 1));
  }
  throw new Error("VIEWS");
}
const pack = series => ({ series, views: median(series), peak: Math.max(...series) });

async function measure(p) {
  const v = await loadViews(p);
  return { ...wikiscore({ languages: p.languages, ids: p.ids, statements: p.statements, views: v.views }, CAL), v };
}

/* ================= vykreslení ================= */

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = n => Math.round(n).toLocaleString("cs-CZ");
const plural = (n, one, few, many) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
const monthLabel = m => +m.slice(4) + "/" + m.slice(0, 4);
const wikiUrl = p => "https://cs.wikipedia.org/wiki/" + encodeURIComponent(p.cs);

function rankText(score, short) {
  const pct = Math.min(99.9, shareBelow(score, CAL));
  if (pct < 1) return short ? "nejníž na stupnici" : `Na samém začátku stupnice. Typický žijící Čech s článkem má wikiscore ${CAL.medianScore}.`;
  const p = pct.toLocaleString("cs-CZ", { maximumFractionDigits: pct >= 99 ? 1 : 0 });
  return short ? `víc než ${p} % žijících Čechů s článkem`
    : `Známější než <b>${p} %</b> žijících Čechů s článkem na Wikipedii. Typický člověk s článkem má wikiscore ${CAL.medianScore}.`;
}

function metaLine(p) {
  const bits = [esc(p.desc), p.born ? "nar. " + p.born : "",
    `<a href="https://www.wikidata.org/wiki/${p.qid}" target="_blank" rel="noopener">Wikidata</a>`];
  return bits.filter(Boolean).join(" · ");
}

function axesHtml(p, s) {
  const spike = s.v.peak >= 4 * Math.max(1, s.v.views)
    ? ` · špička ${fmt(s.v.peak)} v ${monthLabel(MONTHS[s.v.series.indexOf(s.v.peak)])}` : "";
  const row = (cls, label, val, raw) => `<div class="ax ${cls}"><span class="al">${label}</span>
    <span class="at"><span class="af" data-w="${Math.round(val * 100)}"></span></span>
    <span class="an">${Math.round(val * 100)}</span><span class="ar">${raw}</span></div>`;
  return row("lang", "Jazyky", s.languages, `${p.languages} ${plural(p.languages, "jazyková verze", "jazykové verze", "jazykových verzí")} Wikipedie`)
    + row("rec", "Záznamy", s.records, `${p.ids} ${plural(p.ids, "záznam", "záznamy", "záznamů")} v katalozích a databázích, ${p.statements} ${plural(p.statements, "údaj", "údaje", "údajů")} na Wikidatech`)
    + row("read", "Čtenost", s.readers, `medián ${fmt(s.v.views)} zobrazení měsíčně${spike}`);
}

// šířky a výšky jdou přes CSSOM — inline style atributy by CSP (style-src 'self') zablokovala
function animateBars(root) {
  requestAnimationFrame(() => root.querySelectorAll(".af").forEach(el => { el.style.width = el.dataset.w + "%"; }));
}
function drawSpark(el, endsEl, series) {
  const max = Math.max(1, ...series);
  el.innerHTML = series.map((v, i) => `<i title="${monthLabel(MONTHS[i])}: ${fmt(v)}"></i>`).join("");
  el.querySelectorAll("i").forEach((bar, i) => { bar.style.height = (100 * series[i] / max) + "%"; });
  endsEl.innerHTML = `<span>${monthLabel(MONTHS[0])}</span><span>max. ${fmt(max)}</span><span>${monthLabel(MONTHS[23])}</span>`;
}

function status(el, text, isError) {
  el.textContent = text || "";
  el.classList.toggle("err", !!isError);
}
function errMsg(e) {
  const m = String(e?.message || e);
  if (m === "VIEWS") return "Čtenost se teď nepodařilo stáhnout (Wikimedia omezuje počet dotazů). Zkus to za chvíli znovu.";
  if (/429/.test(m)) return "Wikidata teď omezují počet dotazů. Zkus to za minutu znovu.";
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Nepodařilo se spojit s Wikidaty. Zkontroluj připojení a zkus to znovu.";
  return "Něco se pokazilo: " + m;
}
function setUrl(query) { history.replaceState(null, "", query ? "?" + query : location.pathname); }
async function copyLink(btn) {
  try { await navigator.clipboard.writeText(location.href); btn.textContent = "Odkaz zkopírován ✓"; }
  catch { btn.textContent = "Zkopíruj adresu z prohlížeče"; }
  setTimeout(() => { btn.textContent = btn.dataset.label; }, 2200);
}

/* ================= přepínání režimů ================= */

function setMode(mode) {
  const fight = mode === "fight";
  $("#modeScore").setAttribute("aria-pressed", String(!fight));
  $("#modeFight").setAttribute("aria-pressed", String(fight));
  $("#paneScore").classList.toggle("hide", fight);
  $("#paneFight").classList.toggle("hide", !fight);
}
$("#modeScore").onclick = () => { setMode("score"); setUrl(current ? "osoba=" + current.qid : ""); };
$("#modeFight").onclick = () => { setMode("fight"); setUrl(fightPair ? `a=${fightPair[0]}&b=${fightPair[1]}` : "souboj"); };

/* ================= Wikiscore ================= */

let current = null;   // právě zobrazený člověk
let scoreSeq = 0;     // pozdě doběhlý starší výpočet nesmí přepsat novější

$("#formScore").onsubmit = async e => {
  e.preventDefault();
  const name = $("#nameS").value.trim();
  if (!name) return;
  const seq = ++scoreSeq;
  busyScore(true); status($("#statusS"), "Hledám…");
  try {
    const r = choose(name, await findCandidates(name));
    if (seq !== scoreSeq) return;
    if (r.error) {
      hideScore(); status($("#statusS"), r.error, true);
      showCandidates(r.others, "Žijící Češi s podobným jménem:");
      return;
    }
    showCandidates(r.others);
    await showScore(r.pick, seq, r.note);
  } catch (err) { if (seq === scoreSeq) { hideScore(); status($("#statusS"), errMsg(err), true); } }
  finally { if (seq === scoreSeq) busyScore(false); }
};

function showCandidates(others, heading = "Hledáš někoho jiného?") {
  const box = $("#candsS");
  if (!others.length) { box.classList.add("hide"); box.innerHTML = ""; return; }
  box.innerHTML = `<span class="ask">${heading}</span>` + others.map(p =>
    `<button type="button" class="cand" data-q="${p.qid}">${esc(p.name)}<small>${esc(p.desc || (p.born ? "nar. " + p.born : ""))}</small></button>`).join("");
  box.classList.remove("hide");
}
$("#candsS").onclick = e => {
  const b = e.target.closest("[data-q]");
  if (b) runScore(people[b.dataset.q]);
};
$("#topList").onclick = e => {
  const b = e.target.closest("[data-q]");
  if (b) { $("#candsS").classList.add("hide"); scoreByQid(b.dataset.q); window.scrollTo({ top: 0, behavior: "smooth" }); }
};

async function runScore(p) {
  const seq = ++scoreSeq;
  busyScore(true);
  try { await showScore(p, seq); }
  catch (err) { if (seq === scoreSeq) { hideScore(); status($("#statusS"), errMsg(err), true); } }
  finally { if (seq === scoreSeq) busyScore(false); }
}

async function scoreByQid(qid) {
  const seq = ++scoreSeq;
  busyScore(true); status($("#statusS"), "Načítám…");
  try {
    const [p] = people[qid] ? [people[qid]] : await loadPeople([qid]);
    if (seq !== scoreSeq) return;
    if (!p) { status($("#statusS"), "Tohohle člověka jsem ve Wikidatech nenašel.", true); return; }
    $("#nameS").value = p.name;
    const why = whyNot(p);
    if (why || !p.human) { hideScore(); status($("#statusS"), notFoundMessage(p.name, [p]), true); return; }
    await showScore(p, seq);
  } catch (err) { if (seq === scoreSeq) { hideScore(); status($("#statusS"), errMsg(err), true); } }
  finally { if (seq === scoreSeq) busyScore(false); }
}

async function showScore(p, seq, note = "") {
  status($("#statusS"), "Stahuju čtenost a počítám…");
  const s = await measure(p);
  if (seq !== scoreSeq) return;
  current = p;
  $("#nameS").value = p.name;
  $("#nameOutS").innerHTML = `<a href="${wikiUrl(p)}" target="_blank" rel="noopener">${esc(p.name)}</a>`;
  $("#metaS").innerHTML = metaLine(p);
  $("#scoreS").textContent = s.score;
  $("#rankS").innerHTML = rankText(s.score);
  $("#axesS").innerHTML = axesHtml(p, s);
  drawSpark($("#sparkS"), $("#sparkEndsS"), s.v.series);
  $("#resultS").classList.remove("hide");
  animateBars($("#resultS"));
  status($("#statusS"), note);
  setUrl("osoba=" + p.qid);
}
function hideScore() { $("#resultS").classList.add("hide"); $("#candsS").classList.add("hide"); }
function busyScore(b) { $("#goS").disabled = b; }

$("#challengeS").onclick = () => {
  if (!current) return;
  setSide("A", current);
  $("#nameB").value = ""; sides.B = emptySide();
  setMode("fight"); setUrl("souboj");
  $("#nameB").focus();
};
$("#copyS").dataset.label = $("#copyS").textContent;
$("#copyS").onclick = () => copyLink($("#copyS"));

function renderTop() {
  $("#topList").innerHTML = CAL.top.slice(0, 10).map((p, i) =>
    `<li><span class="n">${i + 1}.</span><button type="button" data-q="${p.qid}">${esc(p.name)}</button><span class="s">${p.score}</span></li>`).join("");
  const d = new Date(CAL.generated + "T12:00:00Z");
  $("#topNote").textContent = `Stav k ${d.getUTCDate()}. ${d.getUTCMonth() + 1}. ${d.getUTCFullYear()}. Klikni na jméno pro podrobnosti.`;
}

/* ================= Wikifight ================= */

const emptySide = () => ({ query: "", cands: [], qid: null });
const sides = { A: emptySide(), B: emptySide() };
let fightPair = null;
let fightSeq = 0;

// nastaví stranu přímo na konkrétního člověka (ze sdíleného odkazu, ukázky nebo z Wikiscore)
function setSide(side, p) {
  sides[side] = { query: p.name, cands: [p], qid: p.qid };
  $("#name" + side).value = p.name;
  fillPicker(side);
}

function fillPicker(side) {
  const sel = $("#pick" + side), st = sides[side];
  if (st.cands.length <= 1) { sel.classList.remove("show"); sel.innerHTML = ""; }
  else {
    sel.innerHTML = st.cands.map(c => `<option value="${c.qid}">${esc(c.name)}${c.desc ? " — " + esc(c.desc) : ""}</option>`).join("");
    sel.value = st.qid;
    sel.classList.add("show");
  }
  $("#hint" + side).textContent = st.note
    || (st.cands.length > 1 ? `${st.cands.length} ${plural(st.cands.length, "nositel", "nositelé", "nositelů")} jména — případně vyber jiného` : "");
}

$("#formFight").onsubmit = async e => {
  e.preventDefault();
  const qa = $("#nameA").value.trim(), qb = $("#nameB").value.trim();
  if (!qa || !qb) { status($("#statusF"), "Zadej obě jména.", true); return; }
  const seq = ++fightSeq;
  busyFight(true); status($("#statusF"), "Hledám…");
  try {
    // hledá se jen změněné jméno; nezměněné drží výběr z rozbalovátka
    const look = async (side, q) => {
      if (q === sides[side].query && sides[side].qid) return null;
      const r = choose(q, await findCandidates(q));
      if (r.error) { sides[side] = emptySide(); return r.error; }
      sides[side] = { query: q, cands: [r.pick, ...r.others], qid: r.pick.qid, note: r.note };
      return null;
    };
    const problems = (await Promise.all([look("A", qa), look("B", qb)])).filter(Boolean);
    if (seq !== fightSeq) return;
    fillPicker("A"); fillPicker("B");
    if (problems.length) { hideFight(); status($("#statusF"), problems.join(" "), true); return; }
    await runFight(seq);
  } catch (err) { if (seq === fightSeq) { hideFight(); status($("#statusF"), errMsg(err), true); } }
  finally { if (seq === fightSeq) busyFight(false); }
};

["A", "B"].forEach(side => {
  $("#pick" + side).onchange = async () => {
    sides[side].qid = $("#pick" + side).value;
    const seq = ++fightSeq;
    busyFight(true);
    try { await runFight(seq); }
    catch (err) { if (seq === fightSeq) status($("#statusF"), errMsg(err), true); }
    finally { if (seq === fightSeq) busyFight(false); }
  };
});

async function runFight(seq) {
  const A = people[sides.A.qid], B = people[sides.B.qid];
  if (A.qid === B.qid) { hideFight(); status($("#statusF"), "Souboj sám se sebou by skončil remízou. Zadej dva různé lidi.", true); return; }
  status($("#statusF"), "Stahuju čtenost a počítám…");
  const [sa, sb] = await Promise.all([measure(A), measure(B)]);
  if (seq !== fightSeq) return;
  renderFighter($("#cardA"), A, sa);
  renderFighter($("#cardB"), B, sb);
  const [cA, cB] = [$("#cardA"), $("#cardB")];
  cA.classList.remove("win", "lose"); cB.classList.remove("win", "lose");
  if (sa.score === sb.score) $("#verdict").innerHTML = `Remíza! Oba mají <b>${sa.score}</b>.`;
  else {
    const aWins = sa.score > sb.score, [w, ws, ls] = aWins ? [A, sa.score, sb.score] : [B, sb.score, sa.score];
    (aWins ? cA : cB).classList.add("win"); (aWins ? cB : cA).classList.add("lose");
    const d = ws - ls;
    $("#verdict").innerHTML = `Vyhrává <b class="w">${esc(w.name)}</b> o ${d} ${plural(d, "bod", "body", "bodů")} (${ws} : ${ls}).`;
  }
  const axisWinner = (k, label, cls) => {
    const a = sa[k], b = sb[k];
    const who = Math.abs(a - b) < 0.005 ? "nerozhodně" : esc((a > b ? A : B).name);
    return `<span><i class="${cls}"></i>${label}: ${who}</span>`;
  };
  $("#axisWins").innerHTML = axisWinner("languages", "Jazyky", "c-lang") + axisWinner("records", "Záznamy", "c-rec") + axisWinner("readers", "Čtenost", "c-read");
  ["#arena", "#axisWins", "#fightActions"].forEach(s => $(s).classList.remove("hide"));
  animateBars($("#arena"));
  status($("#statusF"), "");
  fightPair = [A.qid, B.qid];
  setUrl(`a=${A.qid}&b=${B.qid}`);
}

function renderFighter(card, p, s) {
  card.innerHTML = `<div class="crown">Vítěz</div>
    <div class="fname"><a href="${wikiUrl(p)}" target="_blank" rel="noopener">${esc(p.name)}</a></div>
    <div class="fmeta">${metaLine(p)}</div>
    <div class="bigscore">${s.score}<small>/100</small></div>
    <p class="rank">${rankText(s.score, true)}</p>
    <div class="axes">${axesHtml(p, s)}</div>`;
}
function hideFight() {
  ["#arena", "#axisWins", "#fightActions"].forEach(s => $(s).classList.add("hide"));
  $("#verdict").innerHTML = "";
}
function busyFight(b) { $("#goF").disabled = b; $("#goF").textContent = b ? "Počítám…" : "Utkat se"; }

// souboj rovnou podle QID (sdílený odkaz)
async function fightByQids(qa, qb) {
  const seq = ++fightSeq;
  busyFight(true); status($("#statusF"), "Načítám…");
  try {
    const missing = [qa, qb].filter(q => !people[q]);
    if (missing.length) await loadPeople(missing);
    if (seq !== fightSeq) return;
    const problems = [];
    for (const [side, q] of [["A", qa], ["B", qb]]) {
      const p = people[q];
      if (!p || !p.human) { problems.push(`${q} není člověk ve Wikidatech.`); continue; }
      setSide(side, p);
      if (whyNot(p)) problems.push(notFoundMessage(p.name, [p]));
    }
    if (problems.length) { hideFight(); status($("#statusF"), problems.join(" "), true); return; }
    await runFight(seq);
  } catch (err) { if (seq === fightSeq) { hideFight(); status($("#statusF"), errMsg(err), true); } }
  finally { if (seq === fightSeq) busyFight(false); }
}

$("#examples").insertAdjacentHTML("beforeend", EXAMPLES.map(([a, b], i) =>
  `<button type="button" data-i="${i}">${esc(a.split(" ").pop())} × ${esc(b.split(" ").pop())}</button>`).join(""));
$("#examples").onclick = e => {
  const b = e.target.closest("[data-i]");
  if (!b) return;
  const [a, c] = EXAMPLES[b.dataset.i];
  $("#nameA").value = a; $("#nameB").value = c;
  $("#formFight").requestSubmit();
};
$("#copyF").dataset.label = $("#copyF").textContent;
$("#copyF").onclick = () => copyLink($("#copyF"));

/* ================= start ================= */

renderTop();
$("#calibText").textContent += ` Kalibrace k ${CAL.generated.split("-").reverse().map(Number).join(". ")}: ${fmt(CAL.population)} lidí.`;

const params = new URLSearchParams(location.search);
const isQid = q => /^Q\d+$/.test(q || "");
if (isQid(params.get("a")) && isQid(params.get("b"))) { setMode("fight"); fightByQids(params.get("a"), params.get("b")); }
else if (params.has("souboj")) setMode("fight");
else if (isQid(params.get("osoba"))) scoreByQid(params.get("osoba"));
