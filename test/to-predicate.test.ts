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

describe('toPredicate field resolution', () => {
    it('lets a tag name a searchable field even with no taggable map', () => {
        const matches = toPredicate(parse('name:x'), {
            fields: { searchable: ['name'] },
        });

        expect(matches({ name: 'xyz' })).toBe(true);
        expect(matches({ name: 'abc' })).toBe(false);
    });
});
