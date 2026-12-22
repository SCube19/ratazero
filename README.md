# RataZero — Kalkulator Kredytu Hipotecznego i Porównywarka Ofert

Statyczna (bezserwerowa) aplikacja webowa dla polskich kredytobiorców gotowa do wdrożenia na **GitHub Pages**, **Cloudflare Pages** lub **Netlify**.

## Główne funkcje
- **Rata miesięczna i czas do zera** — dwa główne wskaźniki wyeksponowane w panelu wyników wraz z pełnym kosztem miesięcznym (rata + nadpłata + polisy + czynsz).
- **Wkład własny 10% vs 20% (optymalny KNF)** — automatyczne przeliczenie kwot, wskaźnik LTV i szybkie przyciski wyboru.
- **Automatyczny punkt odniesienia NBP** — oficjalne średnie oprocentowanie nowo podpisywanych hipotek (ogółem, zmienne, stałe > 1R) i kredytów gotówkowych oraz stopa referencyjna NBP, aktualizowane automatycznie co miesiąc przez GitHub Actions.
- **Kredyt hipoteczny oraz gotówkowy / inny** — tryby dopasowujące widoczne pola.
- **Raty równe i malejące**, **POLSTR/WIBOR + marża**, **wyliczanie realnego RRSO** (Newton-Raphson + bisekcja), **nadpłaty miesięczne i jednorazowe** (stała łączna wpłata vs stała nadpłata + niższa rata).
- **Test budżetu domowego** — 2-segmentowy pasek obciążenia dochodu netto (obowiązkowe koszty + dobrowolna nadpłata) oraz pełny **Stress Test** stóp procentowych.
- **Porównywarka ofert i nieruchomości** — lokalne zapisywanie do 10 scenariuszy (`localStorage`), wyróżnianie najlepszych opcji, wykres porównawczy, eksport CSV oraz wydruk całego raportu do **PDF** (`@media print`).
- **Koszty okołokredytowe (gotówka na start)** — PCC 0%/2%, maksymalna taksa notarialna z VAT, opłaty KW (419 zł), operat i prowizja.
- **Gotowe strony pod Google AdSense**: `polityka-prywatnosci.html`, `regulamin.html`, `poradnik.html`, `o-serwisie.html`, `ads.txt`, `robots.txt`, `sitemap.xml`.

## Automatyczna comiesięczna aktualizacja danych NBP (GitHub Actions)
Plik [`.github/workflows/update-nbp-rates.yml`](.github/workflows/update-nbp-rates.yml) uruchamia skrypt [`scripts/fetch_nbp_rates.py`](scripts/fetch_nbp_rates.py) (czysty Python 3 bez zewnętrznych pakietów) 5. i 18. dnia każdego miesiąca:
1. Pobiera oficjalny plik XML stóp podstawowych NBP (`https://static.nbp.pl/dane/stopy/stopy_procentowe.xml`).
2. Pobiera oficjalny plik XLSX statystyk stóp procentowych NBP (`https://static.nbp.pl/dane/statystyka/inne/stopy_proc_pl_srdW.xlsx`) i dopasowuje szeregi po niezmiennych kodach EBC/NBP w kolumnie `fakt`.
3. Zapisuje zaktualizowane pliki `data/nbp-rates.json` i `js/nbp-data.js` i wykonuje automatyczny commit **wyłącznie wtedy, gdy NBP opublikował nowe dane**.

Aby włączyć automatyczne commity w swoim repozytorium GitHub:
1. Wejdź w **Settings → Actions → General → Workflow permissions**.
2. Wybierz **Read and write permissions** i kliknij **Save**.
3. Możesz od razu przetestować działanie ręcznie w zakładce **Actions → Aktualizacja danych rynkowych NBP → Run workflow**.
4. Lokalnie możesz też uruchomić ręcznie: `python scripts/fetch_nbp_rates.py`.

## Szybkie wdrożenie na GitHub Pages
1. Usuń stary plik `Kalkulator Spłaty Kredytu Hipotecznego.html` (opcjonalnie, jeśli nie potrzebujesz już kopii roboczej).
2. Uzupełnij swoje dane kontaktowe w `polityka-prywatnosci.html`, `regulamin.html` i `o-serwisie.html` (szukaj `[DO UZUPEŁNIENIA]`).
3. Zaktualizuj docelową domenę w `robots.txt` i `sitemap.xml`.
4. Wypchnij repozytorium na GitHub i włącz **Settings → Pages → Deploy from a branch (`main` / `/ (root)`)**.
5. Podłącz własną domenę (np. `.pl`) — wymagane do akceptacji Google AdSense — i zaznacz **Enforce HTTPS**.

## Aktywacja Google Analytics 4 (RODO / Consent Mode v2)
1. W [Google Analytics](https://analytics.google.com/) utwórz usługę i strumień danych Web dla `https://ratazero.pl`, a następnie skopiuj **Identyfikator pomiaru** (`G-XXXXXXXXXX`).
2. W jednym pliku [`js/analytics.js`](js/analytics.js) w obiekcie `GA4_CONFIG` wklej swój `measurementId` i zmień `enabled: true`.
3. Zrób `git commit && git push` — analityka uruchomi się na wszystkich 5 podstronach, z zachowaniem pełnego RODO (skrypt GA4 ładuje się dopiero po kliknięciu „Akceptuj analitykę”, z równorzędnym przyciskiem „Tylko niezbędne” i możliwością cofnięcia zgody w stopce).

## Aktywacja Google AdSense (po uzyskaniu zgody)
1. W `ads.txt` odkomentuj linię i wpisz swój identyfikator `pub-XXXXXXXXXXXXXXXX`.
2. W `index.html` odkomentuj blok **Google Consent Mode v2** w `<head>` i włącz w panelu AdSense wbudowany baner RODO (TCF v2.2 CMP).
3. W `js/constants.js` w obiekcie `ADS_CONFIG` ustaw `enabled: true`, wklej `clientId` oraz ID slotów (`topBanner`, `inContent`, `bottomBanner`, `sideLeft`, `sideRight`).
