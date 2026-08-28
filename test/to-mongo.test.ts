import { describe, expect, it } from 'vitest';
import { UnknownFieldError, parse, toMongo } from '../src/index';
import { FieldSpec } from '../src/types';

const ONE: FieldSpec = { searchable: ['name'] };
const MANY: FieldSpec = {
    searchable: ['name', 'code'],
    taggable: { name: 'name', code: 'code', worked: 'hours.worked' },
};

describe('toMongo', () => {
    it('matches everything for an empty query', () => {
        expect(toMongo(parse(''), MANY)).toEqual({});
    });

    it('matches a single searchable field directly', () => {
        expect(toMongo(parse('TES'), ONE)).toEqual({
            name: { $regex: '\\bTES', $options: 'i' },
        });
    });

    it('spreads a bare term across every searchable field', () => {
        expect(toMongo(parse('TES'), MANY)).toEqual({
            $or: [
                { name: { $regex: '\\bTES', $options: 'i' } },
                { code: { $regex: '\\bTES', $options: 'i' } },
            ],
        });
    });

    it('narrows a tagged term to one field', () => {
        expect(toMongo(parse('name:TES'), MANY)).toEqual({
            name: { $regex: '\\bTES', $options: 'i' },
        });
    });

    it('maps a tag to its document path', () => {
        expect(toMongo(parse('worked:40'), MANY)).toEqual({
            'hours.worked': { $regex: '\\b40', $options: 'i' },
        });
    });

    it('uses $nor for negation so a missing field counts as not matching', () => {
        expect(toMongo(parse('NOT name:a'), MANY)).toEqual({
            $nor: [{ name: { $regex: '\\ba', $options: 'i' } }],
        });
    });

    it('builds $and and $or', () => {
        // Only the last word carries the implicit wildcard, so `a` is anchored
        // at both ends and `b` is not.
        expect(toMongo(parse('a AND b'), ONE)).toEqual({
            $and: [
                { name: { $regex: '\\ba\\b', $options: 'i' } },
                { name: { $regex: '\\bb', $options: 'i' } },
            ],
        });
        expect(toMongo(parse('a OR b'), ONE)).toEqual({
            $or: [
                { name: { $regex: '\\ba\\b', $options: 'i' } },
                { name: { $regex: '\\bb', $options: 'i' } },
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
            name: { $regex: '\\bx', $options: 'i' },
        });
    });

    it('says so when nothing at all is queryable', () => {
        expect(() => toMongo(parse('a:b'), { searchable: [] })).toThrow(
            /Known fields: \(none\)/,
        );
    });
});
