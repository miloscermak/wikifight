# Wikifight — jak známý je kdo podle Wikipedie

Wikiscore 1–100 a souboje dvou osobností. Známost žijících Čechů spočítaná jen z otevřených dat
Wikipedie a Wikidat: v kolika jazycích o člověku Wikipedie píše, v kolika katalozích a databázích
je veden a kolik lidí jeho článek čte. Bez umělé inteligence, bez registrace, zdarma.

Projekt [Inspiruj.se](https://inspiruj.se). Metodika vychází ze žebříčku
[Nejslavnější žijící Češi](https://cesi200.inspiruj.se/) ([repo](https://github.com/miloscermak/znamost-cechu)).

## Spuštění

```bash
npm start
```

Pak otevřít http://localhost:8130. (Přes `file://` to nejde, web je ES modul.)

## Kalibrace stupnice

```bash
npm run calibrate
```

Stáhne všechny žijící občany ČR s článkem na české Wikipedii (přes 14 000 lidí), u velkého vzorku
i čtenost, a zapíše dno a strop každé osy do `public/calibration.json`. Trvá pár minut. Stačí
pustit jednou za čas.

## Nasazení

Statický web, Netlify publikuje složku `public/` (viz `netlify.toml`).
