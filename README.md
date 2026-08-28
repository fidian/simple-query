# @fidian/simple-query

A small search query language that compiles to **both** a JavaScript predicate
and a MongoDB filter, so a client and a server can agree on what a search means.

The problem it solves: a table that pages on the server and a table that pages
in the browser should answer a search the same way. Reimplementing the matching
rules on each side guarantees they eventually disagree. Here both backends build
their matching from one shared function, so agreement is structural rather than
a thing tests hope for.

```bash
npm install @fidian/simple-query
```

```typescript
import { parse, toMongo, toPredicate } from '@fidian/simple-query';

const fields = { searchable: ['firstName', 'lastName', 'city'] };
const ast = parse('TEST YORK');

// On the server
collection.find(toMongo(ast, fields));

// In the browser
rows.filter(toPredicate(ast, { fields }));
```

## The language

| Query | Meaning |
| --- | --- |
| `TES` | A word starting with TES. **Matches TEST.** |
| `"TES"` | The whole word TES. Does not match TEST. |
| `TES*` | Identical to `TES` — the trailing wildcard is already implied. |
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
        worked: 'hours.worked',   // a nested path
    },
};
```

A tag naming a field outside the spec throws `UnknownFieldError` rather than
matching nothing. A typo and an empty result set look identical to a user, so
this is deliberate.

## API

### `parse(query: string): Ast | null`

Returns `null` for an empty or whitespace-only query. Both compilers read that
as "match everything", so a blank search box needs no special handling.

Throws `ParseError` with a `position` pointing into the original string.

### `toMongo(ast: Ast | null, fields: FieldSpec): MongoFilter`

Returns a plain, JSON-serializable filter document — `$regex` as a string with
`$options`, so it reads sensibly in a log.

### `toPredicate(ast, options?): (row) => boolean`

```typescript
toPredicate(ast, {
    fields,                          // pass the same spec as toMongo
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
objects, but pass `fields` whenever the results must line up with `toMongo`.

## Notes

Regular expressions are built without the `g` flag. A global expression carries
`lastIndex` between calls, so reusing one across rows makes `test` return
different answers for identical input.

`toMongo` uses `$nor` for negation rather than `$not`, because `$not` cannot
wrap a whole expression and because `$nor` also treats a missing field as "does
not match" — which is how the predicate behaves.

Word boundaries are ASCII in both JavaScript and MongoDB's default regular
expression mode, so the two agree on ASCII input. Non-ASCII word characters are
outside what this has been verified against.

## Development

```bash
npm install
npm test
npm run build
```

The suite in `test/semantics.test.ts` is the important one. It runs a shared
corpus through `toPredicate` and through `toMongo`, evaluating the latter with
[mingo](https://github.com/kofrasa/mingo) — an independent implementation of
MongoDB's query language — and fails if the two ever disagree.

## License

MIT
