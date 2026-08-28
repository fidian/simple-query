import { describe, expect, it } from 'vitest';
import { Query } from 'mingo';
import { parse, toMongo, toPredicate } from '../src/index';
import { FieldSpec } from '../src/types';

/**
 * The reason this package exists.
 *
 * Every case below runs twice: once through `toPredicate` in the browser-side
 * form, and once through `toMongo` evaluated by mingo, an independent
 * implementation of MongoDB's query language. If the two backends ever drift,
 * a case fails here rather than as a user noticing that the same search gives
 * different answers on two screens.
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
        why: 'a bare term carries an implicit trailing wildcard, so it matches TEST, tests and Testing',
    },
    {
        query: '"TES"',
        expected: [3],
        why: 'quoting anchors both ends, so only the whole word TES matches',
    },
    {
        query: 'TES*',
        expected: [1, 2, 3, 5],
        why: 'an explicit trailing wildcard is what a bare term already does',
    },
    {
        query: '*EST',
        expected: [1, 2, 5],
        why: 'a leading wildcard drops the opening anchor, leaving a substring match',
    },
    {
        query: 'TEST YORK',
        expected: [1, 5],
        why: 'adjacent terms are an implicit AND across the whole row',
    },
    {
        query: 'TEST AND YORK',
        expected: [1, 5],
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
        expected: [1, 2, 5],
        why: 'a parenthesized group followed by more input parses, unlike the port source',
    },
    {
        query: 'NOT (TEST OR Boston)',
        expected: [3, 4],
        why: 'negation distributes over a group',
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
        query: 'name:Tes location:Austin',
        expected: [5],
        why: 'two tagged terms combine with the implicit AND',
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

function viaPredicate(query: string): number[] {
    const matches = toPredicate<Row>(parse(query), { fields: FIELDS });

    return ROWS.filter((row) => matches(row)).map((row) => row._id);
}

function viaMongo(query: string): number[] {
    const filter = toMongo(parse(query), FIELDS);
    const compiled = new Query(filter);

    return ROWS.filter((row) => compiled.test(row)).map((row) => row._id);
}

describe('shared semantics', () => {
    for (const testCase of CASES) {
        it(`${JSON.stringify(testCase.query)} — ${testCase.why}`, () => {
            expect(viaPredicate(testCase.query)).toEqual(testCase.expected);
            expect(viaMongo(testCase.query)).toEqual(testCase.expected);
        });
    }

    it('never lets the two backends disagree', () => {
        for (const testCase of CASES) {
            expect(
                viaMongo(testCase.query),
                `backends disagree on ${JSON.stringify(testCase.query)}`,
            ).toEqual(viaPredicate(testCase.query));
        }
    });
});
