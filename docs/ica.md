# ICA: kundkorg, inköpslista och kategorier

Undersökt och testat 2026-11-26 mot ett inloggat ICA-konto i Chrome och butiken
Maxi ICA Stormarknad Häggvik (butiksnummer 1003415). Inga beställningar lades.
Testvaror och testlistor togs bort efteråt.

Allt nedan är ICA:s inofficiella webb-API:er, samma som ica.se och ICA Handla
själva använder. De kan ändras utan förvarning.

## ICA Handla (kundkorg)

E-handeln ligger på `https://handlaprivatkund.ica.se` (Ocados plattform). Butiken
väljs i adressen: `/stores/{butiksnummer}/…`. Butiksnumret är det som står sist i
butikens adress på ica.se.

| Vad | Anrop (prefix `/stores/{nr}/api`) | Inloggning |
|---|---|---|
| Sök | `GET /webproductpagews/v6/product-pages/search?q=…&maxPageSize=10` | Nej. Ger bara produkt-id:n. |
| Produktdetaljer | `PUT /webproductpagews/v6/products` med `["uuid", …]` | Nej, men sessionscookie + `x-csrf-token` krävs. |
| Läs korgen | `GET /cart/v1/carts/active` | Ja |
| Lägg i / ta ur korgen | `POST /cart/v1/carts/active/apply-quantity` med `[{"productId":"uuid","quantity":2}]` | Ja + `x-csrf-token` |

- `quantity` **läggs till** det som finns i korgen. Negativt antal tar bort.
- CSRF-token finns i sidans `window.__INITIAL_STATE__` (`session.csrf.token`), i
  ett inline-skript. Vilken ICA-sida som helst under `/stores/{nr}/` ger en
  anonym session med token, även en 404-sida (~0,5 MB, lättast).
- Produktdata: `name`, `brand`, `packSizeDescription` ("0.5L"), `price.amount`,
  `unitPrice`, `countryOfOrigin`, `available`, `promotions[].description`
  ("3 för 56 kr"), `image.src`, `retailerProductId`.
- Korgsidan är `/stores/{nr}/basket`. Minsta order är 400 kr.
- **Bot-skydd (AWS WAF):** ICA svarar `202` med tom body när det kommer för
  många automatiska anrop, även via Cloudflare-Workern. Spärren kan sitta kvar
  i flera minuter. Appen respekterar den: Workern skickar få anrop (upp till 10
  sökningar delar ett prisanrop via `/ica/batch`), cachar svar i 12 h och
  slutar direkt vid `202`. Appen hämtar priserna i bakgrunden i lugn takt så
  fort inköpslistan finns och pausar 5 minuter när ICA ber om det. Vi försöker
  inte ta oss förbi spärren.
- **Produktindex** per butik i `localStorage` (`matplan.ica.index.v1.<butik>`,
  se `src/api/productIndex.ts`): varje produkt ICA returnerar sparas per id och
  varje sökning som en id-lista. Raderna matchas direkt mot indexet, oavsett
  ålder. Bakgrundshämtningen (`src/store/icaPrefetch.ts`) frågar sedan ICA igen
  i prioritetsordning: först sökningar som saknas i indexet, sedan uppdatering
  av indexerade, dyraste raden först. En sökning frågas inte om förrän den är
  12 h gammal (Workern cachar svaren lika länge). Nya priser skrivs över på
  veckans rader (`src/store/priceRefresh.ts`). Indexet delas mellan enheter
  via matplanering-data som `products/ica-<butik>.json`, på samma sätt som
  Mathems (se `src/store/productSync.ts`).

## ICA-inköpslistan (ICA-appen)

Från en flik på `www.ica.se`: `GET /api/user/information` ger `accessToken`
(några minuter) och `loginState` (2 = inloggad). Sedan
`Authorization: Bearer <token>` mot
`https://apim-pub.gw.ica.se/sverige/digx/shopping-list/v1/api`:

| Vad | Anrop |
|---|---|
| Alla listor | `GET /list/all` |
| Skapa lista med rader | `POST /list` med `{"name":"…","rows":[{"text":"…"}]}` |
| Lägg till rad | `POST /list/{id}/row` med `{"text":"…"}` (valfritt `"quantity":{"amount":2,"unit":"st"}`, `"article":{"id":…}`) |
| Ändra rad | `PUT /row/{id}` med hela raden |
| Ta bort rad / lista | `DELETE /row/{id}`, `DELETE /list/{id}` |
| Varusök (kategori) | `GET …/shoppinglistarticlesearch/v1/search?query=…` |
| Butikssök | `GET …/storesearch/v1/stores/search?query=häggvik` |

Fritext räcker: ICA sorterar raden till rätt avdelning själv. Gatewayen skickar
`Access-Control-Allow-Origin: *`, men token kan bara hämtas på ica.se (Akamai
stoppar serveranrop till `www.ica.se`).

## Så gör appen

- **Sök + pris:** recipe-proxy-Workern har `GET /ica/search?store=&q=` och
  `GET /ica/products?store=&ids=`. Den håller en anonym ICA Handla-session
  per butik i 10 min. I dev kör Vite samma kod under `/ica-api`
  (`vite.config.ts`).
- **Förslag per rad:** `src/store/icaJob.ts` matchar varje rad mot ICA:s
  cachade sökträffar (tidigare val → AI för nya ingredienser om det finns en
  nyckel → bästa träff enligt huvudreglerna) och sparar resultatet på raden
  som `ShoppingItem.ica` med butiksnumret. Jobbet startar av sig självt när
  listan har rader utan förslag och tar raderna i takt med att priserna kommer
  in. Val sparas i `settings.icaProductPreferences` (Mathem: `productPreferences`).
- **Jämförelse:** kortet överst på Inköp (`StoreCompare.tsx`) räknar ihop
  ICA och Mathem för de varor som finns i båda och visar vilken som är
  billigast. Leveransavgift ingår inte.
- **Fylla korg/lista:** "Fyll korgen" i jämförelsekortet och sektionen
  "Handla i butik med ICA-appen" öppnar butikens sida med planen efter `#`
  (`#matplan=` eller `#matplanlista=`, base64 av UTF-8-JSON). Bokmärket
  "Matplanering: fyll" (`STORE_BOOKMARKLET` i `src/api/shops.ts`) känner igen
  Mathem, ICA Handla och ica.se och gör anropen ovan med användarens egen
  inloggning. Det rensar `#…` efteråt så att ett andra klick inte dubblar.
  En ICA-lista med samma namn får bara de rader som saknas.

## Kategorier

Appens kategorier följer ICA:s varugrupper (`src/data/categories.ts`):

| Kategori | ICA-grupp (`articleGroupId` / utökad) |
|---|---|
| Frukt & grönt | 4 |
| Kött & fågel | 6 |
| Chark & färdigmat | 6 → 16 (chark), 14 (färdigmat & sallader) |
| Fisk & skaldjur | 6 → 15 |
| Ost | 6 → 13 |
| Mejeri & ägg | 10 |
| Bröd & bageri | 3 |
| Skafferi | 9 |
| Godis & snacks | 9 → 19 |
| Dryck | 9 → 18 |
| Djupfryst | 5 |
| Hushåll & hygien | 7, 11, 9 → 20–22 |
| Övrigt | – |

`src/data/icaCategories.json` är ICA:s egen indelning av alla ingredienser i
biblioteket och de senaste veckornas listor (584 namn slogs upp i ICA:s varusök,
uppenbara felträffar sållades bort och ett 40-tal rättades för hand). Ordning:
hushållets egna val (`settings.categoryOverrides`) → tabellen → ordregler.
Gamla kategorier i sparade veckor och recept översätts när de laddas.
Inom en kategori sorteras raderna efter ICA:s underavdelning.

För att uppdatera tabellen: kör varusöket för nya ingrediensnamn från en
inloggad ica.se-flik och lägg till dem i JSON-filen.
