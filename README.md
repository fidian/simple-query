# @fidian/simple-query

A small search query language that compiles to a JavaScript predicate, a
MongoDB filter, **and** a SQL clause, so every layer of an application agrees on
what a search means.

The problem it solves: a table that pages on the server and a table that pages
in the browser should answer a search the same way. Reimplementing the matching
rules on each side guarantees they eventually disagree. Here every backend
builds its matching from one shared function, so agreement is structural rather
than a thing tests hope for.

```bash
npm install @fidian/simple-query
```

```typescript
import { parse, toMongo, toPredicate, toSql } from '@fidian/simple-query';

const fields = { searchable: ['firstName', 'lastName', 'city'] };
const ast = parse('TEST YORK');

// In the browser
rows.filter(toPredicate(ast, { fields }));

// On a MongoDB server
collection.find(toMongo(ast, fields));

// On a SQL server
const { text, values } = toSql(ast, fields, { dialect: 'postgres' });
client.query(`SELECT * FROM person WHERE ${text}`, values);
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

Matching is case-insensitive throughout. `AND`, `OR` and `NOT` are recognized in
any case. Precedence is the usual one: `NOT` binds tighter than `AND`, which
binds tighter than `OR`.

An apostrophe counts as a word character, so `don` does not match "don't".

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

A bare term only looks at **string** values, which is what `normalize` is for.
A tagged term coerces numbers, booleans and dates on its own.

Omitting `fields` puts the predicate in an ad-hoc mode: a bare term scans every
top-level string value and any tag is allowed. Convenient for matching loose
objects, but pass `fields` whenever the results must line up with the others.

### `toMongo(ast, fields): MongoFilter`

Returns a plain, JSON-serializable filter document — `$regex` as a string with
`$options`, so it reads sensibly in a log.

### `toSql(ast, fields, options): { text, values }`

`text` is a boolean expression ready for a `WHERE` clause; `values` are its bind
parameters, in order. Search text is never interpolated into the SQL, and column
names come from the field spec rather than from the query, so a tag can only
ever select among the fields you declared.

```typescript
toSql(ast, fields, {
    dialect: 'postgres',   // 'postgres' | 'mysql' | 'sqlite'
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
| `mysql` | `REGEXP_LIKE(col, ?, 'i')` | `?` |
| `sqlite` | `col REGEXP ?` | `?` |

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

**PostgreSQL regular expressions are POSIX, not Perl.** There `\b` means a
*backspace character*, so a Perl-flavored pattern does not merely behave
differently, it matches nothing. The Postgres dialect emits `\m` and `\M` — the
real word anchors, and more precise than `\b` besides — and spells the word
class as `[[:alnum:]_']`.

**Every SQL comparison is wrapped in `COALESCE(..., FALSE)`.** SQL's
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

Word boundaries are ASCII in JavaScript, MongoDB and the SQL engines here, so
they agree on ASCII input. Non-ASCII word characters are outside what this has
been verified against.

## Development

```bash
npm install
npm test
npm run build
```

The suite in `test/semantics.test.ts` is the important one. It runs a shared
corpus of queries through all three backends — `toPredicate` directly, `toMongo`
via [mingo](https://github.com/kofrasa/mingo) (an independent implementation of
MongoDB's query language), and `toSql` against a real SQLite database — and
fails if any of them ever disagree.

PostgreSQL and MySQL output is generated from their documented syntax but is not
executed by the test suite; only SQLite runs live.

## License

MIT
