# @fidian/simple-query

A small search query language that compiles to a JavaScript predicate, a
MongoDB filter, **and** a SQL clause, so every layer of an application agrees on
what a search means.

No runtime dependencies.

The problem it solves: a table that pages on the server and a table that pages
in the browser should answer a search the same way. Reimplementing the matching
rules on each side guarantees they eventually disagree. Here every backend
builds its matching from one shared function, so agreement is structural rather
than a thing tests hope for. A few rare characters are
[the exception](#where-the-backends-still-differ).

```bash
npm install @fidian/simple-query
```

```typescript
import { parse, toMongo, toPredicate, toSql, toString } from '@fidian/simple-query';

const fields = { searchable: ['firstName', 'lastName', 'city'] };
const ast = parse('TEST YORK');

// In the browser
rows.filter(toPredicate(ast, { fields }));

// On a MongoDB server
collection.find(toMongo(ast, fields));

// On a SQL server
const { text, values } = toSql(ast, fields, { dialect: 'postgres' });
client.query(`SELECT * FROM person WHERE ${text}`, values);

// And to see how a query was understood
toString(ast);   // '(TEST AND YORK*)'
```

## The language

| Query | Meaning |
| --- | --- |
| `TES` | A word starting with TES. **Matches TEST.** |
| `FIRST TES` | The whole word FIRST, and anything starting with TES. |
| `"TES"` | The whole word TES. Does not match TEST. |
| `TES*` | An explicit prefix, valid anywhere in the query. |
| `*EST` | Ends the leading anchor, so this is a substring match. |
| `T*T` | An interior wildcard, spanning word characters. |
| `a b` | Both, on the same record. |
| `a AND b` | The same thing, written out. |
| `a OR b` | Either. |
| `NOT a` | Records where `a` does not match. |
| `(a AND b) OR c` | Grouping. |
| `name:Tyler` | Only look at the `name` field. |
| `name:(NOT "Tyler")` | Negation inside a tag needs the parentheses. |

A phrase can also be written in straight single quotes, or in the curly double
quotes that phones and word processors insert unasked. “, ” or „ starts such a
phrase and “ or ” ends it, so “English”, „German“ and „Polish” quotes all work. A
phrase in straight quotes only ends at the same straight quote, and one in curly
quotes only at a curly one: `„red blue"` is a `ParseError`. A backslash makes the
next character part of the phrase, whatever it is. The single curly quotes, ‘, ’
and ‚, do not quote anything.

Matching is case-insensitive throughout. `AND`, `OR` and `NOT` are recognized in
any case. Precedence is the usual one: `NOT` binds tighter than `AND`, which
binds tighter than `OR`.

There are no comparison operators. `<` and `>` are ordinary characters, on the
view that ranges belong in a structured filter where the field's type is known,
not in a free-text box.

### Only the last word grows a wildcard

`TES` matches TEST, but `TES YORK` does **not** — because there TES is a word
the user finished typing, and only the final word is still in progress. This is
what makes a search box feel right as you type without loosening the words
behind the cursor.

```
TES          ->  \bTES              a prefix
FIRST TES    ->  \bFIRST\b  \bTES   FIRST is exact, TES is a prefix
TES FIRST    ->  \bTES\b  \bFIRST   the other way round
TES*  YORK   ->  \bTES  \bYORK      an explicit * works anywhere
a "b"        ->  \ba\b  \bb\b       a quoted last word wildcards nothing
```

The rule follows the query text rather than the parse tree, so in
`(a OR b) c` it is `c` that gets the wildcard.

### Word characters, and what separates them

Apostrophes and underscores are word characters, so "don't" and `snake_case`
each stay one word and `"don"` does not match "don't".

Characters outside ASCII are word characters too, so `café`, `日本` and `😀` search
for exactly that. The exceptions are punctuation and spaces that text from a
word processor or a web page often holds: curly double quotes, the opening
single quote, long dashes, `…`, `•`, `«` and `»`, `¡` and `¿`, non-breaking and
other special spaces, and Chinese, Japanese and full-width punctuation such as
`、`, `・` and `〔`. Those separate words, so `hello` finds “hello” and `blue`
finds "red—blue". The curly apostrophe ’ stays part of its word, as in "don’t".

An accent stored as a separate character does not match the single accented
letter; normalize both sides first when that matters. Upper and lower case are
compared one character at a time, so ß matches its capital ẞ but not "ss". The
long s (ſ), the Kelvin sign and the Ångström sign match s, k and å.

Everything else is a separator, and a separator inside a term matches *any*
separator. `CARBONATE-VITAMIN` finds "CARBONATE VITAMIN" and "CARBONATE/VITAMIN"
alike, and leading or trailing punctuation falls away. Inside quotes a `*` is
one more separator rather than a wildcard, so `"A/*h"` looks for the word A
followed by the word h.

### Bare terms and tags

A bare term is checked against every field named in `searchable`. A tagged term
is checked against one field, named either in `searchable` or in the `taggable`
map, which exists so a friendly name can point at a real path:

```typescript
const fields = {
    searchable: ['name', 'notes'],
    taggable: {
        name: 'name',
        notes: 'notes',
        code: 'shortCode',        // a friendlier name
        worked: 'hours.worked',   // nested in Mongo, qualified in SQL
    },
};
```

A tag naming a field outside the spec throws `UnknownFieldError` rather than
matching nothing. A typo and an empty result set look identical to a user, so
this is deliberate.

## API

### `parse(query: string): Ast | null`

Returns `null` for an empty or whitespace-only query. Every compiler reads that
as "match everything", so a blank search box needs no special handling.

Throws `ParseError` with a `position` pointing into the original string.

Queries that nest more than 500 levels are rejected the same way. Every group,
tag, `NOT` and joined word counts as a level, so this also limits a query to
about 500 words. One term or quoted phrase may have at most 1,000 characters and
100 words; the parts between interior wildcards count as words. The pattern then
fits in MongoDB and in every SQL database here except Redshift, which was not
tested, whatever the characters. A tag may have at most 100 parts. Limit the
length of untrusted queries further if that is still more work than you want to
give your database.

#### Adding a condition to somebody's query

Join the parsed queries, not the strings. In `owner:"bob" ${search}` a search
of `x OR y` changes what the `owner:` part means.

```typescript
const mine = parse('owner:"bob"');
const theirs = parse(search);      // null when it is empty
const ast = theirs ? { type: 'and', left: mine, right: theirs } : mine;
```

To hide rows from somebody, use a field that only your program sets, not a
search through text that others can write. This matters most for `NOT` with
several wildcards, such as `NOT *b*x`: a very long word in the text can make
MongoDB or MariaDB [miss the match](#where-the-backends-still-differ), and then
the hidden row shows up.

### `toPredicate(ast, options?): (row) => boolean`

```typescript
toPredicate(ast, {
    fields,                          // pass the same spec as the others
    normalize: (row) => ({           // decide how non-strings read
        enabled: String(row.enabled),   // false   -> "false"
        name: row.name,
        prices: row.prices.join(' '),   // [1,2,3] -> "1 2 3"
    }),
});
```

A bare term only looks at strings and lists of strings; `normalize` decides how
anything else reads. A list matches when one of its strings does, as in MongoDB:
`tags:red` finds a row whose tags are `["red", "blue"]`, and `NOT tags:red` does
not. A quoted phrase has to be within one entry. Numbers in a list and lists
inside a list are skipped, and a path such as `tags.label` looks at every object
in the list.

What still differs: a tagged term here coerces a number, boolean or date to
text, but MongoDB's `$regex` only matches strings. So `worked:40` finds the
number 40 here and not there. Store such fields as strings when the two must
agree. The SQL backends do not look inside lists at all: they expect a text
column, and PostgreSQL reports an error for an array or a number.

Omitting `fields` puts the predicate in an ad-hoc mode: a bare term scans every
top-level string or list of strings and any tag is allowed. Convenient for
matching loose objects, but pass `fields` whenever the results must line up with
the others.

### `toMongo(ast, fields): MongoFilter`

Returns a plain, JSON-serializable filter document — `$regex` as a string with
`$options`, so it reads sensibly in a log.

### `toString(ast): string`

Renders the *standardized* form rather than the input: grouping is explicit, the
implicit AND is spelled out, and the word that grew a trailing wildcard carries
the `*` that says so. It is the quickest way to see how a query was understood.

```typescript
toString(parse('carbonate vitamin'));   // '(carbonate AND vitamin*)'
toString(parse('a OR b AND c'));        // '(a OR (b AND c*))'
toString(parse('NOT (x y)'));           // '(NOT (x AND y*))'
```

The output re-parses to the same tree, so it round-trips.

### `toSql(ast, fields, options): { text, values }`

`text` is a boolean expression ready for a `WHERE` clause; `values` are its bind
parameters, in order. Search text is never interpolated into the SQL, and column
names come from the field spec rather than from the query, so a tag can only
ever select among the fields you declared.

```typescript
toSql(ast, fields, {
    dialect: 'postgres',   // see the table below
    table: 'person',       // optional, qualifies unqualified columns
    parameterOffset: 1,    // where $1, $2, ... start
});
```

A dotted path is read as a qualified column, so `hours.worked` becomes
`"hours"."worked"` — the natural SQL reading, and different from the nested
document MongoDB sees. Map such fields to real columns in the spec when the two
schemas differ.

| Dialect | Comparison | Placeholders |
| --- | --- | --- |
| `postgres` | `col ~* $1` | `$1`, `$2`, … |
| `cockroachdb` | `col ~* $1` | `$1`, `$2`, … |
| `redshift` | `REGEXP_INSTR(col, $1, 1, 1, 0, 'i') != 0` | `$1`, `$2`, … |
| `mysql` | `REGEXP_LIKE(col, ?, 'i')` | `?` |
| `mariadb` | `col REGEXP ?` | `?` |
| `sqlite` | `col REGEXP ?` | `?` |
| `duckdb` | `REGEXP_MATCHES(col, ?, 'i')` | `?` |
| `sqlserver` | `REGEXP_LIKE(REGEXP_REPLACE(col, …), @p1, 'i')` | `@p1`, `@p2`, … |
| `oracle` | `REGEXP_REPLACE(col, …) LIKE :1`, only with `matching: 'like'` | `:1`, `:2`, … |

Redshift is reached through the PostgreSQL driver, so the placeholders match
even though the comparison does not. CockroachDB has its own choice, because it
rejects the pattern that PostgreSQL gets.

**SQL Server** has regular expressions from SQL Server 2025, in a database with
compatibility level 170. Anything older reports that `REGEXP_LIKE` is not a
function; use `matching: 'like'` there. Name the parameters `p1`, `p2` and so on:

```typescript
const { text, values } = toSql(ast, fields, { dialect: 'sqlserver' });
const request = pool.request();
values.forEach((value, index) => request.input(`p${index + 1}`, value));
await request.query(`SELECT * FROM person WHERE ${text}`);
```

These searches read every row and are slower than `LIKE`, so narrow the rows down
with other conditions where you can. A text of more than 2 MB is an error, which
fails the whole search.

**Oracle** needs `matching: 'like'`; without it `toSql` throws an error. Its
regular expressions have no protection against searches such as `*a*a*b`, which
keep the server busy for minutes on a single long word. Instead, the SQL turns
everything that separates words into spaces, so `LIKE` finds the same words as the
other databases, also next to punctuation. Only an interior `*` is less strict:
it can cross into the next word. Some more things to know about Oracle:

- Column names are quoted, and so case-sensitive. A column created as `name` is
  called `NAME`.
- An empty text is null, so `*` does not find it and `NOT *` does.
- U+0000 in a text does not separate words.
- The session needs a sort order for one language, such as `BINARY` or `GERMAN`. A
  multilingual one, such as `GENERIC_M`, gives the error ORA-12728. Then use
  `ALTER SESSION SET NLS_SORT = BINARY`.
- The database character set has to be AL32UTF8, the default. No other was
  tested.

#### `matching: 'like'`

For an engine with no usable regular expression operator, `matching: 'like'`
compares with `LIKE` against a space-padded, lowercased column:

```sql
COALESCE(LOWER(' ' || "name" || ' ') LIKE $1 ESCAPE '!', FALSE)
```

**This is an approximation, not a translation.** LIKE has no notion of a word,
so a boundary becomes a literal space and `%` spans anything at all. A term
beside punctuation can therefore differ: `T*n` matches "Thomas TEST Johnson"
under LIKE, because `%` crosses the spaces, and does not under the regular
expression, because an interior `*` stays inside one word. Across the shared
test corpus that one query is the only divergence, and the suite asserts the
list so a new one cannot appear unnoticed.

Except in Oracle, only a plain space in the column separates words here.
Punctuation does not, and neither do the curly quotes, long dashes and special
spaces listed above: `hello` does not find “hello” with `matching: 'like'`.

In SQL Server, `matching: 'like'` uses nothing newer than SQL Server 2008. It
ignores the collation of the column, so `café` does not find "cafe" there.

Case folding is explicit because the engines disagree: `LIKE` folds case in
SQLite, does not in PostgreSQL, and asks the collation in MySQL. The escape
character is `!` rather than `\`, which would need different spelling inside a
MySQL string literal.

**SQLite has no built-in `REGEXP`** — the operator calls a function the
application supplies. Register the one exported here and SQLite matches exactly
what the other backends do:

```typescript
import { DatabaseSync } from 'node:sqlite';
import { sqliteRegexp } from '@fidian/simple-query';

const db = new DatabaseSync('app.db');
db.function('regexp', sqliteRegexp);
```

## Notes

### Word boundaries are written out, not `\b`

Patterns list the characters that separate words, as in `(^|[ -&(-/…])`, and
treat every other character as part of a word. One pattern then serves every
backend, for three reasons that each rule out `\b` on its own:

- `\b` is defined by the engine's own idea of a word character, which never
  includes an apostrophe. `\bdon\b` happily matches "don't".
- PostgreSQL and Redshift use POSIX regular expressions, where `\b` is a
  **backspace character**. A pattern using it there does not behave
  differently — it matches nothing.
- `\w` is not the same set everywhere: PostgreSQL and MySQL include accented
  letters, JavaScript and MongoDB do not, and `\W` varies the same way.

Only the spelling of the list differs. A PostgreSQL database with LATIN1
encoding, or a MySQL connection set to latin1, fails on a pattern that holds
characters such as “ or —, even when the search is plain ASCII. So the part of
the list outside ASCII is written as `\u201c` for PostgreSQL and as `\x{201c}`
for MySQL and MariaDB, and as the characters themselves for the rest.
The characters of the search text that are not ASCII get the same treatment for
MySQL and MariaDB: on a latin1 connection `日本` would arrive as `??`, a pattern
that matches every row. Redshift gets only the ASCII part of the list, because no
other form has been tried there; “hello” in curly quotes is one word to it.

In PostgreSQL the escapes are Unicode only when the database encoding is UTF8 or
LATIN1. In other databases, searches in plain ASCII work, but not all others:

- WIN1252, WIN1251, LATIN9 and the like: curly quotes and long dashes do not
  separate words, and a letter that shares a code with `¡`, `«`, `»` or `¿`
  does. `don’t` with a curly apostrophe is never found, so `NOT don’t` returns
  every row. With the `C` locale, letters outside ASCII match in one case only.
- SQL_ASCII: letters outside ASCII are compared byte by byte, so `café` also
  finds "cafè" and `"café"` finds nothing.

SQL Server turns the separators into spaces first and then looks for a pattern
such as `(^|[ ])red([ ]|$)`, because a long phrase would not fit in the 4,000
characters it accepts. The column is converted to `NVARCHAR(MAX)`: for a
`VARCHAR` column, SQL Server would turn `日本` in the pattern into `??`.

The groups capture rather than using `(?:`, since non-capturing groups are a Perl
extension and Redshift only enables Perl-compatible matching behind a flag that
costs real performance.

**Every SQL comparison is wrapped in `COALESCE(..., FALSE)`**, or for SQL Server
and Oracle in `(col IS NOT NULL AND ...)`, because they lack `FALSE`. SQL's
three-valued logic would otherwise change what `NOT` means: a null column makes
the comparison null, `NOT null` is null, and the row silently drops out. The
other two backends treat a missing value as "does not match", so negating it has
to include that row.

Regular expressions are built without the `g` flag. A global expression carries
`lastIndex` between calls, so reusing one across rows makes `test` return
different answers for identical input.

`toMongo` uses `$nor` for negation rather than `$not`, because `$not` cannot
wrap a whole expression and because `$nor` also treats a missing field as "does
not match".

### Where the backends still differ

In the normal matching mode, `toSql` and `toMongo` return the same rows as
`toPredicate`, whatever the collation of the column, except here:

| Search | Backend | Difference |
| --- | --- | --- |
| letters that Unicode gave a second case recently, such as `Ᲊ`, and the pairs `ΐ`/`ΐ`, `ΰ`/`ΰ` and `ﬅ`/`ﬆ` | MongoDB, MariaDB, CockroachDB, DuckDB, SQL Server | finds only the case that was typed, until the database updates its Unicode tables |
| a character that the database encoding does not have, such as `日` in LATIN1 | PostgreSQL | reports an error |
| anything, in a column with a nondeterministic collation | PostgreSQL | reports an error; PostgreSQL 18 accepts `matching: 'like'` |
| several wildcards, such as `*b*x`, when any word in the text has more than 100,000 letters (MongoDB) or 5 million (MariaDB), even if a later word matches | MongoDB, MariaDB | can miss the row without an error, so `NOT` returns it |
| the same, or a phrase, on a word or a run of spaces of about a million characters | MySQL | reports a timeout |
| half of a surrogate pair in the text | JavaScript | databases store U+FFFD in its place, and a search for either looks for U+FFFD |
| any, when a text in the column is larger than 2 MB | SQL Server | reports an error |
| punctuation and case outside ASCII | Redshift | not tested |
| all of them | Oracle | only has [`matching: 'like'`](#matching-like) |

`matching: 'like'` leaves more to the database. SQLite's `LOWER` only folds
ASCII, so `café` does not find "CAFÉ" and `москва` does not find "Москва"; the
same goes for a PostgreSQL database with the `C` locale. Rare second forms of a
letter, such as `ſ` for `s` or `ϑ` for `θ`, are only found as typed. Databases
do not agree on the lower case of `Σ` and `İ`, so a term with one of them, or
with `ς`, binds two patterns, and `İstanbul` also finds "istanbul", so `NOT
İstanbul` leaves out rows with "istanbul" too. The default collations of MySQL
and MariaDB ignore accents, so `café` also finds "cafeteria". A character that a
latin1 column or connection cannot hold can cause an error or wrong results.

A term with interior wildcards, such as `a*b*c`, uses a lookahead and a
backreference in JavaScript, MongoDB, MySQL, MariaDB and SQLite, because those
engines backtrack: with the plain pattern a hostile query could keep them busy
for minutes. This way the time grows with the length of the text, not with its
square or worse. `backtrackingPatternFor` builds that form and `patternFor`
builds the plain one for the other SQL engines, which do not backtrack.

## Upgrading from 0.2.0

- **Characters outside ASCII are part of a word.** `café` no longer finds "caf"
  or "cafeteria", and `日本` no longer finds every row. Common punctuation and
  spaces outside ASCII still separate words.
- **“ ”, „ “ and „ ” quote a phrase.** A curly quote without a partner is a
  `ParseError`. Such quotes inside straight quotes are plain text, as before.
- **`toPredicate` looks inside lists of text.** `tags:red` finds a row with the
  tags `["red", "blue"]`, so `NOT tags:red` no longer does.
- **CockroachDB needs `dialect: 'cockroachdb'`.** It rejects the patterns that
  `'postgres'` now produces.
- **The patterns changed, and differ per database.** Adjust tests or caches that
  compare them, and compare parsed queries instead where you can.
- **`patternFor` is for JavaScript-like engines.** Its result now holds `\x00`,
  which PostgreSQL and Redshift reject. Use `toSql`, which writes the pattern
  for each database.
- **Very long terms, and tags with more than 100 parts, are a `ParseError`.** See [`parse`](#parsequery-string-ast--null).
- **Browsers need `String.prototype.toWellFormed`**, which is newer than ES2022:
  Chrome 111, Firefox 119 or Safari 16.4.

## Development

```bash
npm install
npm test
npm run build
npm run test:package   # install the packed package and use it
```

The suite in `test/semantics.test.ts` is the important one. It runs a shared
corpus of queries through every backend — `toPredicate` directly, `toMongo` via
[mingo](https://github.com/kofrasa/mingo) (an independent implementation of
MongoDB's query language), and `toSql` in both matching modes against a real
SQLite database — and fails if any of them disagree unexpectedly.

mingo and SQLite are development dependencies of the test suite only; the
package itself installs nothing. Only SQLite runs live in the suite. For the
others the suite checks the text of the output. Version 0.3.0 was also compared
with the predicate on real PostgreSQL 18, CockroachDB 25.4, MySQL 9, MariaDB 12,
DuckDB, MongoDB 8, SQL Server 2025 and Oracle 26ai servers. Older versions of SQL
Server and Oracle, and Azure SQL, were not tested. Redshift has never been tested on a real one.

## License

MIT
