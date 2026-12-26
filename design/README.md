# Design – klickbar prototyp av appen

Hela appen ritad i Claude Design som en klickbar prototyp, på två sidor i
canvasen: **Mobil** (390 px) och **Desktop** (1440 px, flytande layout med
sidomeny).
Det här är **utgångspunkten för alla designdiskussioner**: ändra här först,
bygg sedan i `src/`.

- **Canvas:** https://claude.ai/artifact/3c2dFn8R36KAEqeHLJ78Mm (privat – dela via Share-menyn om någon annan ska se den)
- **Källfiler:** `design/project/` – en `.dc.html` per skärm + `canvas.json` (index med positioner och titlar)
- **Exempeldata:** vecka 47, lör 21 – lör 28 nov 2026; app-version 2026.12.2
  (commit `15dfa84`, byggd 2 dec 2026) med de 14 ändringar som appen själv
  listar för de senaste två veckorna

## Skärmar

| Artboard | Motsvarar i appen | Källa i `src/` |
|---|---|---|
| `Main` – Vecka | `/` | `components/SummaryPage.tsx`, `layout/WeekNavigator.tsx` |
| `PlaneraPortioner` | `/planera?steg=portioner` | `steps/PortionsStep.tsx` |
| `PlaneraBrainstorm` | `/planera?steg=brainstorm` | `steps/BrainstormStep.tsx`, `steps/ExtraCookingSection.tsx` |
| `PlaneraSchema` | `/planera?steg=schema` | `steps/ScheduleStep.tsx` |
| `ValjRatt` (modal) | Välj rätt från biblioteket | `steps/DishPicker.tsx` |
| `Tilldela` (modal) | Tilldela matlagning | `steps/ScheduleStep.tsx` (MealAssignPicker) |
| `Recept` | `/recept` (lista) | `recipe/RecipePage.tsx` |
| `ReceptDetalj` | `/recept?dish=…` | `recipe/RecipeDetail.tsx` |
| `BytUt` | Byt ut ett delmoment ("Byt ut" vid t.ex. Ris i receptet) | `recipe/RecipeParts.tsx` (SwapPart) |
| `ReceptAI` (modal) | Förbättringsförslag | `recipe/RecipeAiTools.tsx` |
| `Bibliotek` | `/bibliotek` | `library/LibraryPage.tsx` |
| `Filter` (modal) | Filter i biblioteket | `library/LibraryPage.tsx` |
| `ExporteraRecept` | Exportera recept – alla, ofärdiga eller valda; från biblioteket eller menyn ⋯ i ett recept | `library/RecipeExportPage.tsx`, `utils/recipeTransfer.ts` |
| `ImporteraRecept` | Importera recept – fil eller inklistrat, med val per recept som redan finns | `library/RecipeImportPage.tsx` |
| `RattEditor` (modal) | Redigera rätt | `library/DishEditor.tsx` |
| `Inkop` | `/inkop` | `shopping/ShoppingPage.tsx` m.fl. |
| `Forrad` | `/forrad` | `shopping/StockPage.tsx` |
| `Mer` (modal) | Mer-menyn i flikraden, med "Nytt i appen"-kortet och versionsraden | `layout/AppShell.tsx`, `whatsnew/WhatsNew.tsx` |
| `Spel` | `/spel` | `game/GamePanel.tsx` |
| `Installningar` | `/inst` (versionsrad under Om appen) | `settings/SettingsPage.tsx`, `whatsnew/WhatsNew.tsx` |
| `Login` | PIN-inloggning | `auth/LoginPage.tsx` |
| `Feedback` (modal) | Skicka feedback – öppnas från ikonen i sidhuvudet (mobil), i receptets verktygsrad och längst ner i sidomenyn (desktop); inget svävar över innehållet | `feedback/FeedbackWidget.tsx` |
| `NyttIAppen` | "Nytt i appen" – ändringar per dag, öppnas från Mer, versionsraden och Inställningar | `whatsnew/ChangelogPage.tsx`, `store/whatsNewStore.ts` |
| `TabBar` (komponent) | Flytande flikmeny (grön prick på Mer vid osedda nyheter) | `layout/AppShell.tsx` |
| `Icon` (komponent) | Lucide-ikoner som används | – |

### Desktop (sidan "Desktop", filer med prefix `D`)

| Artboard | Motsvarar |
|---|---|
| `DVecka` | `/` – två kolumner, Idag/Kostnad/Klimat i sidokolumn |
| `DPlanera` | `/planera` – alla tre stegen i en artboard (flikarna byter steg) |
| `DRecept` | `/recept` – delad vy, instruktioner och ingredienser sida vid sida (≥1180 px) |
| `DBibliotek` | `/bibliotek` – kortrutnät |
| `DRattEditor` | Redigera rätt som bred dialog med flikmeny och ingredienstabell |
| `DValjRatt` | Välj rätt som bred dialog |
| `DInkop` | `/inkop` – lista + sidokolumn med Mathem, produktredigerare och Borttagna |
| `DForrad` | `/forrad` – lista + sidokolumn med förslag och Alltid hemma |
| `DSpel` | `/spel` |
| `DInstallningar` | `/inst` |
| `DNyttIAppen` | "Nytt i appen" som undersida i innehållsytan (`whatsnew/ChangelogPage.tsx`) |
| `SideNav` (komponent) | Vänstermenyn i `layout/AppShell.tsx`, med "Nytt i appen"-kort och versionsrad |

Filter-, Tilldela-, AI- och Feedback-dialogerna samt Exportera och Importera
recept finns bara i mobilversion; på desktop har de samma innehåll men visas
centrerade.

### Nytt i appen

Prototypen visar läget med osedda ändringar: kortet på `Mer` och i sidomenyn,
grön prick på Mer-fliken och vid versionsnumret. ✕ på kortet döljer det inom
skärmen. Stäng av tweaken `unseen` på `TabBar`, `SideNav`, `Installningar` och
`DInstallningar` för att se läget efter att listan lästs (inget kort, ingen prick,
"14 ändringar de senaste två veckorna"). Under "Tidigare" visar prototypen
bara de två första dagarna; appen listar upp till 25 äldre ändringar.

Alla länkar fungerar i Play-läget: flikmenyn, kort, knappar, stegväljaren och
modalernas stäng-knappar går till rätt artboard. Interaktiva detaljer (bocka av
varor, byta flik, portionsstegare, filterchips, spelläge på/av) fungerar inom
respektive skärm.

## Tokens (samma som `tailwind.config.js`)

| Token | Värde |
|---|---|
| canvas | `#F5F4EF` |
| ink / soft / muted / faint | `#15171A` / `#3D4046` / `#5C6066` / `#8A8E94` |
| line / line-soft | `#E2E0D8` / `#EEEDE7` |
| brand-600 / 700 (basilikagrön, enda accent) | `#1F6B45` / `#16503A` |
| mint / mint-ink / mint-bright | `#DDF3E4` / `#0F4A2E` / `#B5F0C9` |
| Typsnitt | Inter (text), Manrope 800 (rubriker) |
| Radier | kort 24 px, knappar/chips helt runda, sheets 28 px |

## Arbetsflöde

1. Designändring: redigera filen i `design/project/` (eller i canvasen) och
   publicera om till samma canvas-URL.
2. Ändrades något direkt i canvasen? Läs tillbaka filen från canvasen och
   spara den här så att repot och canvasen är i synk.
3. När designen är klar: implementera i `src/` och håll prototypen uppdaterad
   så att den fortsätter spegla appen.
