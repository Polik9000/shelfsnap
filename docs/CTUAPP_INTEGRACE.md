# Připojení databáze knih ČtuApp (Knižní seznamka)

## Co jsem zjistil (jen čtením veřejného repozitáře)

Zdroj: `ctu-ve-meste/CTUapp_all` (veřejný repozitář, klonován jen pro čtení). Na produkční
server jsem poslal **jediný** neautorizovaný `GET /api/books/search?query=test`, abych ověřil,
že vyžaduje přihlášení. Odpověď byla `401`. Žádné zařízení jsem neregistroval, žádný token
jsem nezískal, nic jsem nezměnil.

| Otázka | Odpověď |
|---|---|
| Existuje vyhledávací endpoint? | Ano: `GET {API}/books/search?query=…` (`BooksController.SearchBooks`), produkční `API` je podle mobilní aplikace `https://cvm.vzdyonline.cz/api`. Dále `GET {API}/books/{id}` (detail) a anonymní `GET {API}/books/cover/{ean}` (obálka). |
| Je veřejný? | **Ne.** Controller má `[Authorize]`, bez JWT vrací `401`. |
| Jak se získá token? | `POST /api/auth/register` s libovolným `DeviceId` vydá krátkodobý JWT a `DeviceSecret`. Je to anonymní registrace zařízení, ale **zapisuje do produkční DB** (`DeviceCredentials`) a vytváří identitu uživatele. Pro cizí aplikaci by to bylo obcházení zamýšlené autentizace, proto jsem to nepoužil. |
| CORS | Politika `StrictCors` povoluje jen `https://ctuvemeste.cz` a `https://www.ctuvemeste.cz`. Webová aplikace z jiné domény endpoint z prohlížeče nezavolá, ani s tokenem. |
| Limity | Globálně 100 požadavků/min na IP (fixed window), registrace 20 / 10 min. |
| Jaké údaje vrací? | `BookDto`: `id`, `ean`, `title`, `description`, `imageUrl`, `publisher`, `series`, `authors[{id, name}]` (+ pole poličky `statusIndex`, `addedAt`, … ve vyhledávání prázdná). |
| Osobní údaje? | Ve výsledku hledání **ne**. Počty uživatelů s knihou v poličce (`user_books`) se používají jen k řazení a nevracejí se. |
| Jak hledá? | `ILIKE '%dotaz%'` v názvu, edici a jménech autorů + přesná shoda EAN. Jen knihy s ISBN 978/979, deduplikace podle názvu, max. 30 výsledků. Nehledá přibližně: nesnese překlep z OCR ani chybějící diakritiku. Indexy `pg_trgm` (GIN) na `Title`, `Series` a `authors.Name` už v DB jsou, takže přibližné hledání jde doplnit levně. |
| Původ dat | Noční importy z B2B feedů Euromedia a Kosmas a z NKP (OAI, MARC21). **Popisy a obálky z B2B feedů mohou mít licenční omezení** pro předávání třetím stranám. Holá bibliografická data (název, autor, ISBN, nakladatel) jsou méně citlivá, ale podmínky smluv s partnery je potřeba ověřit. |

**Závěr:** dnes nelze databázi z ShelfSnapu bezpečně používat. Nejde to přímo z prohlížeče
(chybí autentizace pro třetí aplikaci a CORS) a obejití registrace zařízení nepřichází v úvahu.
ShelfSnap proto obsahuje hotový adaptér (`app/src/sources/adapters.ts`, `CtuAppSource`). Je vypnutý
a začne fungovat, jakmile backend nabídne jednu z variant níže.

## Doporučené řešení: veřejný read-only katalogový endpoint (varianta A)

Nový endpoint v backendu ČtuApp, oddělený od uživatelských endpointů:

```
GET /api/catalog/search?q=<3–6 slov z hřbetu>&limit=10      (bez přihlášení)
→ [{ "id": 123, "ean": "9788025702220", "title": "Válka s mloky",
     "authors": [{ "id": 1, "name": "Karel Čapek" }], "publisher": "Academia", "series": null }]
```

- **Jen bibliografická pole:** žádný `description`, `imageUrl` z feedů, `user_books` ani statistiky.
  Pokud licence dovolí, lze přidat odkaz na obálku přes `/books/cover/{ean}`.
- **Přibližné hledání:** `unaccent` + `pg_trgm` (`word_similarity`) nad názvem a jmény autorů.
  Server vrátí kandidáty, ShelfSnap je přeřadí vlastním porovnávačem (ten je otestovaný na OCR chybách).
- **Ochrana:** samostatný rate limit (např. 30 / min / IP), délka dotazu max. 120 znaků, `limit` max. 20.
  CORS politika jen pro tento endpoint, s doménou, kde poběží ShelfSnap. API klíč v prohlížeči
  nic neochrání (byl by veřejný), proto ochranu zajišťuje rate limit a read-only data.
- ShelfSnap posílá jen slova přečtená z hřbetu, nikdy fotku ani nic o uživateli.

Náčrt (ASP.NET Core 10, EF Core, PostgreSQL). Před nasazením je potřeba ho ověřit na stagingu:

```csharp
// Program.cs
builder.Services.AddCors(o => o.AddPolicy("CatalogCors", p => p
    .WithOrigins("https://<domena-shelfsnap>")          // doplnit
    .WithMethods("GET").AllowAnyHeader()));
// do AddRateLimiter(...)
options.AddPolicy("catalog", ctx => PerIpFixedWindow(ctx, "catalog", TimeSpan.FromMinutes(1), 30));

// Controllers/CatalogController.cs
[ApiController, Route("api/catalog"), AllowAnonymous]
[EnableCors("CatalogCors"), EnableRateLimiting("catalog")]
public class CatalogController(AppDbContext db) : ControllerBase
{
    public record AuthorRef(int Id, string Name);
    public record CatalogBook(int Id, string? Ean, string Title, List<AuthorRef> Authors, string? Publisher, string? Series);

    [HttpGet("search")]
    public async Task<IActionResult> Search([FromQuery] string q, [FromQuery] int limit = 10, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(q) || q.Length > 120) return BadRequest();
        limit = Math.Clamp(limit, 1, 20);
        var digits = new string(q.Where(char.IsDigit).ToArray());
        IQueryable<Book> books = db.Books.AsNoTracking();
        if (digits.Length == 13)
            books = books.Where(b => b.Ean == digits);
        else
        {
            // ids via trigram word similarity on unaccented, lower-cased title and author names
            var ids = await db.Database.SqlQuery<int>($@"
                SELECT b.""Id"" AS ""Value"" FROM books b
                WHERE f_unaccent(lower({q})) <% f_unaccent(lower(b.""Title""))
                UNION
                SELECT ba.""BookId"" FROM ""BookAuthors"" ba JOIN authors a ON a.""Id"" = ba.""AuthorId""
                WHERE f_unaccent(lower({q})) <% f_unaccent(lower(a.""Name""))
                LIMIT 200").ToListAsync(ct);
            books = books.Where(b => ids.Contains(b.Id));
        }
        var result = await books
            .Where(b => b.Ean != null && (b.Ean.StartsWith("978") || b.Ean.StartsWith("979")))
            .Select(b => new CatalogBook(b.Id, b.Ean, b.Title,
                b.BookAuthors.Select(ba => new AuthorRef(ba.Author.Id, ba.Author.Name)).ToList(), b.Publisher, b.Series))
            .Take(limit).ToListAsync(ct);
        return Ok(result);
    }
}
```

```sql
-- migrace (názvy tabulek ověřit podle AppDbContext; běží jednou, data nemění)
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE OR REPLACE FUNCTION f_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$ SELECT public.unaccent('public.unaccent', $1) $$;
CREATE INDEX IF NOT EXISTS ix_books_title_unaccent_trgm ON books USING gin (f_unaccent(lower("Title")) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_authors_name_unaccent_trgm ON authors USING gin (f_unaccent(lower("Name")) gin_trgm_ops);
```

Přesné názvy tabulek a sloupců (`books`, `authors`, `BookAuthors`) je potřeba ověřit
v `AppDbContext`/migracích. Pořadí a práh (`pg_trgm.word_similarity_threshold`) je dobré vyladit
na kopii databáze, ideálně na hřbetech z `dataset/`.

## Varianta B: export katalogu do zařízení (bez API)

Administrátor ČtuApp občas vyexportuje jen bibliografická pole (EAN, název, autoři, nakladatel,
edice) do JSON. ShelfSnap je importuje do místního katalogu (Nastavení → Obnovit ze zálohy →
sloučit, formát viz `app/src/db/exportImport.ts`). Výhody: žádné API, žádný CORS, funguje offline,
nejrychlejší párování. Nevýhody: data nejsou aktuální, export musí splnit licenční podmínky
feedů. Pro desítky tisíc záznamů by v aplikaci bylo vhodné doplnit index pro rychlé předvýběr
kandidátů (dnes se porovnává se všemi záznamy).

## Varianta C (nedoporučuji): stávající `/books/search` se servisním tokenem

Technicky funguje režim `books-search` v nastavení ShelfSnapu s tokenem. Token se ale musí obnovovat
přes `DeviceSecret`, takže by tajemství muselo ležet v prohlížeči, a stejně chybí CORS.
Hodí se nanejvýš pro lokální testy přes proxy.

## Co mi zpřístupnit a jak integraci dokončit

1. **Rozhodnutí:** varianta A (doporučuji), nebo B.
2. **Pro variantu A:**
   - souhlas se změnou repozitáře `ctu-ve-meste/CTUapp_all` (připravím samostatný PR, nemerguji ho),
     tedy přístup k repozitáři s právem push pro tuto session (`add_repo` s `access: push`),
   - doménu, na které poběží ShelfSnap (pro CORS),
   - potvrzení, která pole smí ven (bez `description`/obálek, dokud není jasná licence feedů),
   - ideálně staging nebo anonymizovaný dump DB bez tabulek uživatelů (`user_books`,
     `DeviceCredentials`, `DeviceTokens`, …), na kterém endpoint a indexy ověřím.
3. **Po nasazení** v ShelfSnapu: Nastavení → povolit online dohledání → Databáze ČtuApp:
   zapnout, adresa `https://cvm.vzdyonline.cz/api`, režim „veřejný katalogový endpoint“. Token není
   potřeba. Adaptér respektuje vlastní limit 30 dotazů/min, výsledky ukládá do mezipaměti a
   v pořadí zdrojů je hned za místním katalogem.
4. **Pro variantu B:** export (nebo skript, který ho z DB vytvoří) ve formátu
   `[{ean, title, authors[], publisher, series}]`. Převod do zálohy ShelfSnapu doplním.

Nikdy nepotřebuji: produkční hesla, JWT klíč, Google API klíč backendu, přístup k uživatelským datům.
