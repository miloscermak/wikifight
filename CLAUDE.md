# CLAUDE.md — Wikifight

Web, který měří **známost žijících Čechů jen z otevřených dat Wikipedie a Wikidat**, bez
jazykových modelů a bez API klíčů. Dva režimy:

- **Wikiscore** — jeden člověk → skóre 1–100, rozpad na tři osy, pořadí v populaci, čtenost po měsících.
- **Wikifight** — souboj dvou lidí, vítěz podle wikiscore, kdo vyhrál kterou osu.

Měří se jen **žijící občané ČR (P27 = Q213) s článkem na české Wikipedii**. Propagační projekt
Inspiruj.se (zdarma, pro workshopy a přednášky). Metodika vychází z projektu
[znamost-cechu](https://github.com/miloscermak/znamost-cechu) (žebříček cesi200.inspiruj.se),
ve kterém je tahle složka vnořená (rodičovské repo ji ignoruje přes `.gitignore`).

## Soubory

| Soubor | Co dělá |
|---|---|
| `public/index.html` | markup obou režimů, metodika, box Inspiruj.se |
| `public/styles.css` | vzhled (paleta sdílená s cesi200, bez webových fontů) |
| `public/app.js` | hledání lidí, stažení dat, vykreslení, sdílitelné odkazy (ES modul) |
| `public/score.js` | **výpočet wikiscore — sdílený webem i kalibrací**, ať počítají totéž |
| `public/calibration.json` | výstup kalibrace: dno a strop os, tabulka percentilů, top 30 |
| `public/_headers` | bezpečnostní hlavičky Netlify (CSP) |
| `scripts/calibrate.js` | kalibrace stupnice nad celou populací (Node 18+, bez závislostí) |
| `netlify.toml` | publish = `public/`, žádný build |

## Jak spustit

`npm start` (= `python3 -m http.server 8130 --directory public`) → http://localhost:8130.
Přes `file://` to **nejde**: `app.js` je ES modul a načítá `calibration.json` přes `fetch`.

## Wikiscore (1–100)

Tři osy, každá logaritmicky mezi dnem a stropem → 0–1, vážený průměr × 100, minimum 1:

| Osa | Váha | Data |
|---|---|---|
| **Jazyky** | 20 % | počet jazykových verzí **Wikipedie** (ne všech sitelinků — Commons, Wikicitáty atd. se nepočítají) |
| **Záznamy** | 50 % | 0,75 × identifikátory (`wikibase:identifiers` — katalogy, knihovny, databáze) + 0,25 × počet údajů (`wikibase:statements`) |
| **Čtenost** | 30 % | medián měsíční čtenosti cs.wiki za 24 celých měsíců, **jen lidé (agent `user`, bez botů)**; chybějící měsíc = 0 |

- Váhy a vnitřní mix záznamů jsou stejné jako datový koeficient v cesi200 (ať se výsledky dají porovnat).
- **Dno** osy = 1. percentil populace, **strop** = maximum mezi žijícími Čechy (u čtenosti maximum
  z měřených). Hodnoty nad stropem se ořežou na 1. Stovku by dostal jen ten, kdo je nejlepší ve všech osách.
- Stupnice je **absolutní** (pevné kotvy z kalibrace), ne relativní vůči tomu, kdo se zrovna hledá.
- „Známější než X %" = tabulka `below[skóre]` z náhodného vzorku 2 500 lidí s čteností.
- ⚡ špička: když maximum měsíce ≥ 4× medián, ukáže se u čtenosti měsíc špičky.
- Známá vada: strop počtu údajů drží šachista Vlastimil Jansa (286) — Wikidata ukládají každé
  ELO hodnocení jako samostatný údaj. Dílčí osa má jen 12,5 % váhy, proto zatím ponecháno.

## Kalibrace (`npm run calibrate`)

1. SPARQL: celá populace (P27 Q213, P31 Q5, bez P570, s cs článkem, narození ≥ dnešní rok − 110).
2. Počet Wikipedií po dávkách 400 přes `FILTER(STRENDS(STR(?site), ".wikipedia.org/"))`.
   **Nepoužívat `?site wikibase:wikiGroup "wikipedia"`** — Blazegraph pak začne od všech článků
   všech Wikipedií a dotaz padá na timeout (500).
3. Čtenost: deterministický náhodný vzorek 2 500 + top 250 podle každé osy + lidé z měsíčních
   top 1000 cs.wiki (kandidáti na strop čtenosti). Cache v `.calibrate-cache.json` (gitignored).
4. Výstup `public/calibration.json`. **Přepočítat jednou za čas** (třeba čtvrtletně) — kotvy se
   jinak nemění, takže skóre se mezi kalibracemi hýbe jen se čteností.

Trvá to pár minut. User-Agent nese jen odkaz na repo (kontakt lze přepsat `UA_CONTACT=…`), nikdy e-mail.

## Datové zdroje webu (vše z prohlížeče, CORS přes `origin=*`)

1. Hledání: fulltext s `haswbstatement:P31=Q5 haswbstatement:P27=Q213 -haswbstatement:P570`
   (žijící Češi, stačí příjmení, diakritika nevadí) + `wbsearchentities` (rozepsané jméno)
   + fulltext mezi všemi lidmi (aby web uměl říct „Karel Gott už nežije").
2. Jeden SPARQL dotaz přes `VALUES` → počty, cs článek, narození, úmrtí, občanství, popisky.
3. Wikimedia pageviews, měsíční endpoint, 1 dotaz na osobu.

Výběr kandidáta (`choose()` v `app.js`): když zadané celé jméno patří někomu, kdo neprojde
(zemřel, cizinec, bez cs článku), **nesmí se tiše spočítat žijící jmenovec** — ukáže se důvod.

## Pravidla

- Žádný build, žádný backend, žádné závislosti, žádné localStorage. HTML/CSS/vanilla JS v oddělených souborech.
- **CSP `style-src 'self'`**: v generovaném HTML nesmí být `style="…"`. Šířky a výšky přes
  `element.style` (CSSOM), skrývání třídou `.hide`.
- SPARQL jako prostý GET bez vlastních hlaviček (jinak CORS preflight). Popisky vždy `"cs,mul,en"`.
  Nikdy nepoužít název vázané proměnné jako alias v `GROUP_CONCAT(... AS ?x)` (→ HTTP 500).
- Člověk s víc daty narození vrací víc řádků → vždy slučovat podle QID.
- **Výpadek ≠ nula.** Pageviews 404 = opravdu nulová čtenost; 429/5xx/síť = výpadek → web
  skóre neukáže a řekne „zkus to za chvíli", kalibrace takového člověka vynechá.
- Rozsah čtenosti končí **minulým** měsícem (běžící měsíc API vrací neúplný) a konec musí být
  **poslední den měsíce** (`…1130`), ne `…1101` — jinak API vrátí poslední měsíc jen za jeden den.
- Kalibrace posílá SPARQL přes **POST** (dávka 400 QID by v GET adrese skončila HTTP 431);
  web v prohlížeči zůstává u GET (posílá max. ~36 QID).
- Změna vzorce → upravit `score.js` a **přepočítat kalibraci**, jinak top 30 a percentily nesedí.
- Komentáře česky, názvy proměnných anglicky, commity anglicky v imperativu.

## Sdílení

URL nese stav: `?osoba=Q…` (wikiscore), `?a=Q…&b=Q…` (souboj), `?souboj` (prázdný souboj).
Odkaz se po výpočtu přepíše přes `history.replaceState`.

## Nasazení

- Repo: https://github.com/miloscermak/wikifight (veřejné)
- Web: **https://wikifight.inspiruj.se** (vlastní doména od 17. 12. 2026; Netlify projekt `wikifightcz`,
  publish `public/`, stará adresa wikifightcz.netlify.app funguje dál)
- Netlify je napojený na GitHub: `git push` do `main` = automatické nasazení.
- Patička nese box Inspiruj.se a podpis AIdventu 2026, den 17 (článek `~/ai/advent26/dny/17.md`).
  Styly podpisu jsou v `styles.css`, ne inline (CSP).

## Otevřené úkoly

- OG obrázek pro sdílení (teď jen textové meta tagy).
- Zátěž na workshopu: 30 lidí za jednou NAT IP může narazit na limity Wikimedie. Ověřit; při
  potížích Netlify Function jako proxy s cache.
- Lidé jen s československým občanstvím (Q33946) bez Q213 se neměří — ověřit, kolik jich chybí.
- Starší rozpracovaná mezinárodní verze je v `~/ai/wikifight` (bez remote, nenasazená) — tahle ji nahrazuje.
