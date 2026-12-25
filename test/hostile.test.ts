import { describe, expect, it } from 'vitest';
import {
    ParseError,
    parse,
    patternFor,
    regexFor,
    toMongo,
    toPredicate,
    toSql,
    toString,
    tokenize,
    UnknownFieldError,
} from '../src/index';
import { TermNode } from '../src/types';

const FIELDS = { searchable: ['name'], taggable: { title: 'name' } };

describe('names every object inherits', () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
        it(`rejects ${name} as a tag`, () => {
            const ast = parse(`${name}:x`);

            expect(() => toPredicate(ast, { fields: FIELDS })).toThrow(
                UnknownFieldError,
            );
            expect(() => toMongo(ast, FIELDS)).toThrow(UnknownFieldError);
            expect(() => toSql(ast, FIELDS, { dialect: 'postgres' })).toThrow(
                UnknownFieldError,
            );
        });
    }

    it('does not read them from a row', () => {
        class Row {
            get kind() {
                return 'widget';
            }
        }

        expect(toPredicate(parse('a.constructor.name:Object'))({ a: {} })).toBe(
            false,
        );
        expect(toPredicate(parse('kind:widget'))(new Row())).toBe(true);
        expect(
            toPredicate(parse('constructor:x'))({ constructor: 'x' }),
        ).toBe(true);
    });

    it('treats an undefined mapping as undeclared', () => {
        const fields = {
            searchable: [],
            taggable: { a: undefined } as unknown as Record<string, string>,
        };

        expect(() => toMongo(parse('a:x'), fields)).toThrow(UnknownFieldError);
    });
});

it('treats an invalid date as missing', () => {
    expect(toPredicate(parse('when:2026'))({ when: new Date(NaN) })).toBe(false);
});

describe('deep queries', () => {
    const deep = {
        groups: `${'('.repeat(50000)}x${')'.repeat(50000)}`,
        nots: `${'NOT '.repeat(50000)}x`,
        tags: `${'a:('.repeat(50000)}x${')'.repeat(50000)}`,
        words: 'a '.repeat(50000),
        ors: `${'a OR '.repeat(50000)}a`,
        ands: `${'a AND '.repeat(50000)}a`,
    };

    for (const [name, query] of Object.entries(deep)) {
        it(`reports ${name} as a ParseError`, () => {
            expect(() => parse(query)).toThrow(ParseError);
        });
    }

    it('works in every backend up to the limit', () => {
        for (const query of [
            'a '.repeat(501),
            `${'('.repeat(500)}a${')'.repeat(500)}`,
            `${'NOT '.repeat(500)}a`,
        ]) {
            const ast = parse(query);

            expect(toPredicate(ast, { fields: FIELDS })({ name: 'a' })).toBe(
                true,
            );
            expect(parse(toString(ast))).toEqual(ast);
            toMongo(ast, FIELDS);
            toSql(ast, FIELDS, { dialect: 'sqlite' });
        }
    });

    it('counts groups that are open, not all groups', () => {
        expect(() => parse('(a) OR '.repeat(499) + '(a)')).not.toThrow();
    });
});

it('gives MongoDB a flat list, since it limits nesting to 100', () => {
    const filter = toMongo(parse('a '.repeat(200)), FIELDS);

    expect(filter['$and']).toHaveLength(200);
    expect(toMongo(parse('a (b OR c OR d) e'), FIELDS)).toMatchObject({
        $and: [{}, { $or: [{}, {}, {}] }, {}],
    });
});

describe('several wildcards in one word', () => {
    it('do not backtrack catastrophically', () => {
        const query = `${'a*'.repeat(12)}b`;
        const row = { name: 'a'.repeat(200) };
        const ast = parse(query);
        const filter = toMongo(ast, FIELDS) as { name: { $regex: string } };
        const sql = toSql(ast, FIELDS, { dialect: 'sqlite' });
        const start = performance.now();

        expect(toPredicate(ast, { fields: FIELDS })(row)).toBe(false);
        expect(new RegExp(filter.name.$regex, 'i').test(row.name)).toBe(false);
        expect(new RegExp(sql.values[0] as string, 'i').test(row.name)).toBe(
            false,
        );
        expect(performance.now() - start).toBeLessThan(1000);
    });

    it('match exactly what the plain pattern does', () => {
        // Every term and text here is small, so the plain form is quick.
        let seed = 1;
        const pick = (from: string, length: number) =>
            Array.from({ length }, () => {
                seed = (seed * 48271) % 2147483647;
                return from.charAt(seed % from.length);
            }).join('');
        let matched = 0;

        for (let i = 0; i < 20000; i += 1) {
            const term: TermNode = {
                type: 'term',
                value: pick("ab**-'1", 3 + (i % 8)),
                quoted: false,
                openStart: i % 2 === 0,
                openEnd: i % 3 === 0,
            };
            const text = pick("aabbAB -'1", 12);
            const plain = new RegExp(patternFor(term), 'i').test(text);

            matched += plain ? 1 : 0;
            expect(regexFor(term).test(text), `${term.value} on ${text}`).toBe(
                plain,
            );
        }

        expect(matched).toBeGreaterThan(1000);
        // Compiles 40000 patterns, which takes a while on a busy machine.
    }, 60000);
});

it('reports a quoted string that ends in a backslash', () => {
    expect(() => tokenize('"abc\\')).toThrow(ParseError);
});
