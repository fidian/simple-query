import { describe, expect, it } from 'vitest';
import { UnknownFieldError, parse, toPredicate } from '../src/index';
import { FieldSpec } from '../src/types';

const FIELDS: FieldSpec = {
    searchable: ['name'],
    taggable: { name: 'name', enabled: 'enabled', prices: 'prices' },
};

describe('toPredicate', () => {
    it('matches everything for an empty query', () => {
        expect(toPredicate(parse(''))({ anything: true })).toBe(true);
    });

    it('scans every top-level string value when no spec is given', () => {
        const matches = toPredicate(parse('York'));

        expect(matches({ a: 'New York', b: 'x' })).toBe(true);
        expect(matches({ a: 'Boston', b: 'x' })).toBe(false);
    });

    it('ignores non-string values for a bare term', () => {
        const matches = toPredicate(parse('40'));

        expect(matches({ hours: 40 })).toBe(false);
        expect(matches({ hours: '40' })).toBe(true);
    });

    it('coerces values for a tagged term', () => {
        const matches = toPredicate(parse('enabled:false'), {
            fields: FIELDS,
        });

        expect(matches({ enabled: false })).toBe(true);
        expect(matches({ enabled: true })).toBe(false);
    });

    it('uses the normalize callback to decide how a row reads', () => {
        interface Row {
            enabled: boolean;
            name: string;
            prices: number[];
        }

        const options = {
            fields: FIELDS,
            normalize: (row: Row) => ({
                enabled: String(row.enabled),
                name: row.name,
                prices: row.prices.join(' '),
            }),
        };
        const row: Row = {
            enabled: false,
            name: 'Testing',
            prices: [1, 2, 3],
        };

        expect(toPredicate<Row>(parse('enabled:false'), options)(row)).toBe(
            true,
        );
        expect(toPredicate<Row>(parse('prices:2'), options)(row)).toBe(true);
        expect(toPredicate<Row>(parse('prices:9'), options)(row)).toBe(false);
    });

    it('restricts a bare term to the searchable fields', () => {
        const matches = toPredicate(parse('secret'), { fields: FIELDS });

        expect(matches({ name: 'secret plan' })).toBe(true);
        expect(matches({ name: 'plan', hidden: 'secret' })).toBe(false);
    });

    it('treats a missing field as not matching', () => {
        const matches = toPredicate(parse('name:anything'), {
            fields: FIELDS,
        });

        expect(matches({})).toBe(false);
        expect(matches({ name: null })).toBe(false);
    });

    it('negating a missing field matches', () => {
        const matches = toPredicate(parse('name:(NOT anything)'), {
            fields: FIELDS,
        });

        expect(matches({})).toBe(true);
    });

    it('rejects a tag outside the spec', () => {
        expect(() =>
            toPredicate(parse('bogus:x'), { fields: FIELDS }),
        ).toThrow(UnknownFieldError);
    });

    it('allows any tag when no spec is given', () => {
        const matches = toPredicate(parse('bogus:x'));

        expect(matches({ bogus: 'xyz' })).toBe(true);
    });

    it('survives a null row', () => {
        expect(toPredicate(parse('a'))(null)).toBe(false);
    });
});

describe('toPredicate value coercion', () => {
    const spec: FieldSpec = {
        searchable: ['name'],
        taggable: { when: 'when', nested: 'a.b', thing: 'thing' },
    };

    it('reads a Date as its ISO string', () => {
        const matches = toPredicate(parse('when:2026'), { fields: spec });

        expect(matches({ when: new Date('2026-03-04T05:06:07Z') })).toBe(true);
        expect(matches({ when: new Date('2019-03-04T05:06:07Z') })).toBe(false);
    });

    it('walks a dotted path', () => {
        const matches = toPredicate(parse('nested:deep'), { fields: spec });

        expect(matches({ a: { b: 'deep value' } })).toBe(true);
        expect(matches({ a: {} })).toBe(false);
    });

    it('stops walking when the path runs into a non-object', () => {
        const matches = toPredicate(parse('nested:deep'), { fields: spec });

        expect(matches({ a: 'not an object' })).toBe(false);
    });

    it('does not match a value with no text form', () => {
        const matches = toPredicate(parse('thing:x'), { fields: spec });

        expect(matches({ thing: { nested: 'x' } })).toBe(false);
    });
});

describe('toPredicate and lists', () => {
    const fields: FieldSpec = {
        searchable: ['tags'],
        taggable: {
            tags: 'tags',
            label: 'tags.label',
            first: 'tags.0',
        },
    };

    // What MongoDB 8 returned for the same filters and documents.
    const cases: { query: string; tags: unknown; found: boolean }[] = [
        { query: 'red', tags: ['red', 'blue'], found: true },
        { query: 'NOT red', tags: ['red', 'blue'], found: false },
        { query: 'tags:red', tags: ['red', 'blue'], found: true },
        { query: 'tags:(NOT red)', tags: ['red', 'blue'], found: false },
        { query: 'NOT red', tags: ['blue'], found: true },
        // Two words may be in different entries, but a phrase may not.
        { query: 'red blue', tags: ['red', 'blue'], found: true },
        { query: '"red blue"', tags: ['red', 'blue'], found: false },
        { query: '"red blue"', tags: ['green', 'a red blue b'], found: true },
        { query: 'red', tags: [], found: false },
        { query: 'NOT red', tags: [], found: true },
        { query: '*', tags: [], found: false },
        { query: '*', tags: [''], found: true },
        // Only the text in a mixed list counts.
        { query: 'red', tags: [40, true, null, 'red'], found: true },
        { query: 'tags:40', tags: [40, 'red'], found: false },
        // A list inside a list is not searched.
        { query: 'red', tags: [['red']], found: false },
        { query: 'tags:red', tags: [['red'], 'blue'], found: false },
        { query: 'red', tags: [{ label: 'red' }], found: false },
        // A path goes through the objects in a list.
        { query: 'label:red', tags: [{ label: 'red' }], found: true },
        { query: 'label:red', tags: [1, { label: ['red'] }], found: true },
        { query: 'label:red', tags: [[{ label: 'red' }]], found: false },
        { query: 'label:red', tags: null, found: false },
        { query: 'NOT label:red', tags: null, found: true },
        { query: 'label:red', tags: [null, { label: null }], found: false },
        { query: 'first:red', tags: ['red', 'blue'], found: true },
        { query: 'first:blue', tags: ['red', 'blue'], found: false },
        { query: 'first:red', tags: [['red']], found: false },
        { query: 'first:red', tags: [{ 0: 'red' }], found: true },
        { query: 'first:red', tags: { 0: 'red' }, found: true },
    ];

    for (const { query, tags, found } of cases) {
        it(`${query} on ${JSON.stringify(tags)}`, () => {
            expect(toPredicate(parse(query), { fields })({ tags })).toBe(found);
        });
    }

    it('scans lists of strings when no spec is given', () => {
        expect(toPredicate(parse('red'))({ a: 1, b: ['x', 'red'] })).toBe(true);
        expect(toPredicate(parse('red'))({ a: 1, b: [['red']] })).toBe(false);
    });
});

describe('toPredicate field resolution', () => {
    it('lets a tag name a searchable field even with no taggable map', () => {
        const matches = toPredicate(parse('name:x'), {
            fields: { searchable: ['name'] },
        });

        expect(matches({ name: 'xyz' })).toBe(true);
        expect(matches({ name: 'abc' })).toBe(false);
    });
});
