import { describe, expect, it } from 'vitest';
import { UnknownFieldError, parse, toMongo } from '../src/index';
import { FieldSpec } from '../src/types';
import { endOf, LITERAL, startOf } from './separators';

const START = startOf(LITERAL);
const END = endOf(LITERAL);

const ONE: FieldSpec = { searchable: ['name'] };
const MANY: FieldSpec = {
    searchable: ['name', 'code'],
    taggable: { name: 'name', code: 'code', worked: 'hours.worked' },
};

const like = (pattern: string) => ({ $regex: pattern, $options: 'i' });

describe('toMongo', () => {
    it('matches everything for an empty query', () => {
        expect(toMongo(parse(''), MANY)).toEqual({});
    });

    it('matches a single searchable field directly', () => {
        expect(toMongo(parse('TES'), ONE)).toEqual({
            name: like(`${START}TES`),
        });
    });

    it('spreads a bare term across every searchable field', () => {
        expect(toMongo(parse('TES'), MANY)).toEqual({
            $or: [{ name: like(`${START}TES`) }, { code: like(`${START}TES`) }],
        });
    });

    it('narrows a tagged term to one field', () => {
        expect(toMongo(parse('name:TES'), MANY)).toEqual({
            name: like(`${START}TES`),
        });
    });

    it('maps a tag to its document path', () => {
        expect(toMongo(parse('worked:40'), MANY)).toEqual({
            'hours.worked': like(`${START}40`),
        });
    });

    it('uses $nor for negation so a missing field counts as not matching', () => {
        expect(toMongo(parse('NOT name:a'), MANY)).toEqual({
            $nor: [{ name: like(`${START}a`) }],
        });
    });

    it('builds $and and $or', () => {
        // Only the last word carries the implicit wildcard, so `a` is anchored
        // at both ends and `b` is not.
        expect(toMongo(parse('a AND b'), ONE)).toEqual({
            $and: [
                { name: like(`${START}a${END}`) },
                { name: like(`${START}b`) },
            ],
        });
        expect(toMongo(parse('a OR b'), ONE)).toEqual({
            $or: [
                { name: like(`${START}a${END}`) },
                { name: like(`${START}b`) },
            ],
        });
    });

    it('matches nothing when there is nothing to search', () => {
        expect(toMongo(parse('anything'), { searchable: [] })).toEqual({
            _id: { $in: [] },
        });
    });

    it('rejects a tag outside the spec rather than matching nothing', () => {
        expect(() => toMongo(parse('bogus:x'), MANY)).toThrow(
            UnknownFieldError,
        );

        try {
            toMongo(parse('bogus:x'), MANY);
            expect.unreachable('should have thrown');
        } catch (error) {
            expect((error as UnknownFieldError).field).toBe('bogus');
            expect((error as UnknownFieldError).known).toContain('worked');
        }
    });

    it('produces a JSON-serializable filter', () => {
        const filter = toMongo(parse('a OR name:(NOT "b")'), MANY);

        expect(JSON.parse(JSON.stringify(filter))).toEqual(filter);
    });
});

describe('toMongo field resolution', () => {
    it('lets a tag name a searchable field even with no taggable map', () => {
        expect(toMongo(parse('name:x'), ONE)).toEqual({
            name: like(`${START}x`),
        });
    });

    it('says so when nothing at all is queryable', () => {
        expect(() => toMongo(parse('a:b'), { searchable: [] })).toThrow(
            /Known fields: \(none\)/,
        );
    });
});
