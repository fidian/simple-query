import { beforeAll, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Query } from 'mingo';
import { parse, sqliteRegexp, toMongo, toPredicate, toSql } from '../src/index';
import { FieldSpec } from '../src/types';

/**
 * The reason this package exists.
 *
 * Every case below runs three times: through `toPredicate`, through `toMongo`
 * evaluated by mingo (an independent implementation of MongoDB's query
 * language), and through `toSql` executed by a real SQLite database. If the
 * backends ever drift, a case fails here rather than as a user noticing that
 * the same search gives different answers on two screens.
 */

const FIELDS: FieldSpec = {
    searchable: ['name', 'location', 'notes'],
    taggable: {
        name: 'name',
        location: 'location',
        notes: 'notes',
        // A friendly tag name pointing at a different path, and a dotted path,
        // both of which MongoDB resolves and the predicate must match.
        code: 'shortCode',
        worked: 'hours.worked',
    },
};

interface Row {
    _id: number;
    name: string;
    location: string;
    notes: string;
    shortCode: string;
    hours: { worked: string };
}

const ROWS: Row[] = [
    {
        _id: 1,
        name: 'Thomas TEST Johnson',
        location: 'New YORK City',
        notes: '',
        shortCode: 'ZQX',
        hours: { worked: '40' },
    },
    {
        _id: 2,
        name: 'Tyler',
        location: 'Boston',
        notes: 'likes tests',
        shortCode: 'TY',
        hours: { worked: '8' },
    },
    {
        _id: 3,
        name: 'TES',
        location: 'Chicago',
        notes: '',
        shortCode: 'TS',
        hours: { worked: '40' },
    },
    {
        _id: 4,
        name: "Don't Panic",
        location: 'Earth',
        notes: '',
        shortCode: 'DP',
        hours: { worked: '0' },
    },
    {
        _id: 5,
        name: 'Testing York',
        location: 'Austin',
        notes: '',
        shortCode: 'TE',
        hours: { worked: '12' },
    },
];

const CASES: { query: string; expected: number[]; why: string }[] = [
    {
        query: 'TES',
        expected: [1, 2, 3, 5],
        why: 'the last word carries an implicit trailing wildcard, so it matches TEST, tests and Testing',
    },
    {
        query: '"TES"',
        expected: [3],
        why: 'quoting anchors both ends, so only the whole word TES matches',
    },
    {
        query: 'TES*',
        expected: [1, 2, 3, 5],
        why: 'an explicit trailing wildcard is what the last word already does',
    },
    {
        query: '*EST',
        expected: [1, 2, 5],
        why: 'a leading wildcard drops the opening anchor, leaving a substring match',
    },
    {
        query: 'TEST YORK',
        expected: [1],
        why: 'adjacent terms are an implicit AND, and only YORK is wildcarded, so Testing York misses',
    },
    {
        query: 'TEST AND YORK',
        expected: [1],
        why: 'explicit AND agrees with the implicit form',
    },
    {
        query: 'Boston OR Chicago',
        expected: [2, 3],
        why: 'OR actually works, unlike the implementation this was ported from',
    },
    {
        query: 'NOT TES',
        expected: [4],
        why: 'negating a bare term requires that no searchable field matches',
    },
    {
        query: '(TEST AND YORK) OR Boston',
        expected: [1, 2],
        why: 'a parenthesized group followed by more input parses, unlike the port source',
    },
    {
        query: 'NOT (TEST OR Boston)',
        expected: [3, 4, 5],
        why: 'negation distributes over a group; Testing survives because TEST is anchored here',
    },
    { query: 'name:Tyler', expected: [2], why: 'a tag scopes a term to a field' },
    {
        query: 'name:(NOT "Tyler")',
        expected: [1, 3, 4, 5],
        why: 'negation inside a tag is written as a parenthesized sub-expression',
    },
    {
        query: 'code:TY',
        expected: [2],
        why: 'a tag may map to a different document path',
    },
    {
        query: 'ZQX',
        expected: [],
        why: 'shortCode is taggable but not searchable, so a bare term must not reach it',
    },
    {
        query: 'code:ZQX',
        expected: [1],
        why: 'the same field is reachable when named explicitly',
    },
    {
        query: "don't",
        expected: [4],
        why: 'an apostrophe is a word character, so the word stays intact',
    },
    {
        query: 'worked:40',
        expected: [1, 3],
        why: 'a dotted path resolves the same way in both backends',
    },
    {
        query: 'name:Testing location:Austin',
        expected: [5],
        why: 'two tagged terms combine with the implicit AND',
    },
    {
        query: 'Test York',
        expected: [1],
        why: 'Test is not the last word, so it is anchored and does not reach Testing',
    },
    {
        query: 'York Test',
        expected: [1, 5],
        why: 'the same two words the other way round: now Test is wildcarded and Testing matches',
    },
    {
        query: 'Thomas OR (Tyler AND Boston)',
        expected: [1, 2],
        why: 'AND binds tighter than OR',
    },
    {
        query: 'T*n',
        expected: [5],
        why: 'an interior wildcard spans word characters only',
    },
    {
        query: '"New YORK"',
        expected: [1],
        why: 'a quoted phrase matches literal spacing',
    },
    {
        query: 'NOT NOT Tyler',
        expected: [2],
        why: 'double negation cancels',
    },
    {
        query: '',
        expected: [1, 2, 3, 4, 5],
        why: 'an empty query matches everything',
    },
    {
        query: '   ',
        expected: [1, 2, 3, 4, 5],
        why: 'a whitespace-only query is empty too',
    },
];

/**
 * The same fields as a flat table. A dotted path means a nested document to
 * MongoDB but a qualified column to SQL, so the SQL side maps `worked` to a
 * real column instead.
 */
const SQL_FIELDS: FieldSpec = {
    searchable: ['name', 'location', 'notes'],
    taggable: {
        name: 'name',
        location: 'location',
        notes: 'notes',
        code: 'shortCode',
        worked: 'hoursWorked',
    },
};

let database: DatabaseSync;

beforeAll(() => {
    database = new DatabaseSync(':memory:');
    database.function('regexp', sqliteRegexp);
    database.exec(
        'CREATE TABLE person (id INTEGER, name TEXT, location TEXT,' +
            ' notes TEXT, shortCode TEXT, hoursWorked TEXT)',
    );

    const insert = database.prepare(
        'INSERT INTO person VALUES (?, ?, ?, ?, ?, ?)',
    );

    for (const row of ROWS) {
        // Empty notes go in as NULL rather than '', so the generated SQL has
        // to survive three-valued logic to agree with the other backends.
        insert.run(
            row._id,
            row.name,
            row.location,
            row.notes === '' ? null : row.notes,
            row.shortCode,
            row.hours.worked,
        );
    }
});

function viaPredicate(query: string): number[] {
    const matches = toPredicate<Row>(parse(query), { fields: FIELDS });

    return ROWS.filter((row) => matches(row)).map((row) => row._id);
}

function viaMongo(query: string): number[] {
    const filter = toMongo(parse(query), FIELDS);
    const compiled = new Query(filter);

    return ROWS.filter((row) => compiled.test(row)).map((row) => row._id);
}

function viaSqlite(query: string): number[] {
    const { text, values } = toSql(parse(query), SQL_FIELDS, {
        dialect: 'sqlite',
    });
    const rows = database
        .prepare(`SELECT id FROM person WHERE ${text} ORDER BY id`)
        .all(...values) as { id: number }[];

    return rows.map((row) => row.id);
}

function viaSqliteLike(query: string): number[] {
    const { text, values } = toSql(parse(query), SQL_FIELDS, {
        dialect: 'sqlite',
        matching: 'like',
    });
    const rows = database
        .prepare(`SELECT id FROM person WHERE ${text} ORDER BY id`)
        .all(...values) as { id: number }[];

    return rows.map((row) => row.id);
}

describe('shared semantics', () => {
    for (const testCase of CASES) {
        it(`${JSON.stringify(testCase.query)} — ${testCase.why}`, () => {
            expect(viaPredicate(testCase.query)).toEqual(testCase.expected);
            expect(viaMongo(testCase.query)).toEqual(testCase.expected);
            expect(viaSqlite(testCase.query)).toEqual(testCase.expected);
        });
    }

    /**
     * LIKE cannot express a word boundary, so the LIKE form is an
     * approximation rather than a translation. Its divergences are listed
     * here explicitly: a query missing from this map has to agree with the
     * regular expression form exactly, so a *new* divergence fails the suite.
     */
    const LIKE_DIVERGES = new Map<string, number[]>([
        // `%` spans anything at all, where `[\w_']*` cannot cross a space.
        // So T*n also reaches the n of "Thomas TEST Johnson".
        ['T*n', [1, 5]],
    ]);

    describe('the LIKE form', () => {
        for (const testCase of CASES) {
            const expected =
                LIKE_DIVERGES.get(testCase.query) ?? testCase.expected;

            it(`${JSON.stringify(testCase.query)}`, () => {
                expect(viaSqliteLike(testCase.query)).toEqual(expected);
            });
        }
    });

    it('never lets the backends disagree', () => {
        for (const testCase of CASES) {
            const label = `backends disagree on ${JSON.stringify(testCase.query)}`;
            const predicate = viaPredicate(testCase.query);

            expect(viaMongo(testCase.query), label).toEqual(predicate);
            expect(viaSqlite(testCase.query), label).toEqual(predicate);
        }
    });
});

describe('characters outside ASCII are word characters', () => {
    const names = [
        'caf',
        'un café noir',
        'CAFÉ',
        'cafe\u0301',
        'naïve',
        'na ve',
        '日本 旅行',
        '日本語',
        'Москва',
        'party 😀 time',
        '“hello” world',
        'red—blue',
        'red\u00a0blue',
        '東京！大阪',
        "don't",
        'don’t',
        'ΣΟΦΟΣ',
        'σοφος',
        'straße',
        'STRASSE',
        'KAPI',
        'kapı',
        'a\tb',
        'a\nb',
        'back\\slash',
        '[x] $5',
        '',
        'nul\0byte',
        '京都・奈良',
    ];
    const fields: FieldSpec = { searchable: ['name'] };
    const cases: {
        query: string;
        expected: string[];
        skipSqlite?: boolean;
    }[] = [
        { query: '"caf"', expected: ['caf'] },
        { query: 'café', expected: ['un café noir', 'CAFÉ'] },
        // The same letter written as two characters is not the same text.
        { query: 'cafe\u0301', expected: ['cafe\u0301'] },
        { query: 'naïve', expected: ['naïve'] },
        { query: '日本', expected: ['日本 旅行', '日本語'] },
        { query: '"日本"', expected: ['日本 旅行'] },
        { query: '*本', expected: ['日本 旅行', '日本語'] },
        { query: 'москва', expected: ['Москва'] },
        { query: '😀', expected: ['party 😀 time'] },
        // Punctuation and special spaces outside ASCII separate words.
        { query: 'hello', expected: ['“hello” world'] },
        { query: 'blue', expected: ['red—blue', 'red\u00a0blue'] },
        { query: '"red blue"', expected: ['red—blue', 'red\u00a0blue'] },
        { query: '“red blue”', expected: ['red—blue', 'red\u00a0blue'] },
        { query: '”red blue“', expected: ['red—blue', 'red\u00a0blue'] },
        { query: '„red blue“', expected: ['red—blue', 'red\u00a0blue'] },
        { query: '„blue red“', expected: [] },
        { query: '“blue red”', expected: [] },
        { query: 'red—blue', expected: ['red—blue', 'red\u00a0blue'] },
        { query: '大阪', expected: ['東京！大阪'] },
        // The curly apostrophe does not.
        { query: '"don"', expected: [] },
        // Case, compared one character at a time.
        { query: 'σοφος', expected: ['ΣΟΦΟΣ', 'σοφος'] },
        { query: 'σοφοσ', expected: ['ΣΟΦΟΣ', 'σοφος'] },
        { query: 'strasse', expected: ['STRASSE'] },
        { query: 'STRAßE', expected: ['straße'] },
        { query: 'kapı', expected: ['kapı'] },
        { query: 'kapi', expected: ['KAPI'] },
        // Line breaks, backslashes and other special characters.
        { query: '"a b"', expected: ['a\tb', 'a\nb'] },
        { query: 'back\\slash', expected: ['back\\slash'] },
        { query: '[x', expected: ['[x] $5'] },
        { query: '$5', expected: ['[x] $5'] },
        // A NUL acts as a word separator (like whitespace), so the predicate
        // and mingo backends find `byte` as its own word inside `nul\0byte`
        // (whereas `nulbyte` would not match). The SQLite leg is skipped:
        // not because simple-query's generated SQL is wrong, but because
        // `node:sqlite` truncates an embedded NUL when it binds a text
        // parameter, and does so inconsistently across builds (some hand the
        // whole string to a user function, some stop at the NUL). That is
        // outside simple-query's control, so cross-engine parity on a
        // NUL-bearing value is not an invariant SQLite can be held to here.
        { query: 'byte', expected: ['nul\0byte'], skipSqlite: true },
        { query: '奈良', expected: ['京都・奈良'] },
        { query: "don't", expected: ["don't"] },
        { query: 'don’t', expected: ['don’t'] },
    ];

    for (const { query, expected, skipSqlite } of cases) {
        it(JSON.stringify(query), () => {
            const ast = parse(query);
            const predicate = toPredicate<{ name: string }>(ast, { fields });
            const mongo = new Query(toMongo(ast, fields));
            const { text, values } = toSql(ast, fields, { dialect: 'sqlite' });
            const sqlite = database.prepare(
                `SELECT ${text} AS found FROM (SELECT ? AS name)`,
            );

            expect(names.filter((name) => predicate({ name }))).toEqual(
                expected,
            );
            expect(names.filter((name) => mongo.test({ name }))).toEqual(
                expected,
            );
            if (!skipSqlite) {
                expect(
                    names.filter((name) => sqlite.get(...values, name)?.found),
                ).toEqual(expected);
            }
        });
    }
});
