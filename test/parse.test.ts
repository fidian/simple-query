import { describe, expect, it } from 'vitest';
import { ParseError, parse } from '../src/index';
import { Ast } from '../src/types';

const term = (value: string, quoted = false): Ast => ({
    type: 'term',
    value,
    quoted,
});

describe('parse', () => {
    it('returns null for an empty query', () => {
        expect(parse('')).toBeNull();
        expect(parse('   \t\n ')).toBeNull();
    });

    it('reads a bare term', () => {
        expect(parse('hello')).toEqual(term('hello'));
    });

    it('reads a quoted term', () => {
        expect(parse('"hello world"')).toEqual(term('hello world', true));
    });

    it('unescapes inside a quoted term', () => {
        expect(parse('"a \\"b\\" c"')).toEqual(term('a "b" c', true));
        expect(parse('"back\\\\slash"')).toEqual(term('back\\slash', true));
    });

    it('joins adjacent terms with an implicit AND', () => {
        expect(parse('a b')).toEqual({
            type: 'and',
            left: term('a'),
            right: term('b'),
        });
    });

    it('treats AND, OR and NOT case insensitively', () => {
        expect(parse('a and b')).toEqual(parse('a AND b'));
        expect(parse('a or b')).toEqual(parse('a OR b'));
        expect(parse('not a')).toEqual(parse('NOT a'));
    });

    it('binds AND tighter than OR', () => {
        expect(parse('a OR b AND c')).toEqual({
            type: 'or',
            left: term('a'),
            right: { type: 'and', left: term('b'), right: term('c') },
        });
    });

    it('binds NOT tighter than AND', () => {
        expect(parse('NOT a b')).toEqual({
            type: 'and',
            left: { type: 'not', operand: term('a') },
            right: term('b'),
        });
    });

    it('builds a scope for a tag', () => {
        expect(parse('name:Tyler')).toEqual({
            type: 'scope',
            field: 'name',
            operand: term('Tyler'),
        });
    });

    it('scopes a quoted value', () => {
        expect(parse('name:"Tyler"')).toEqual({
            type: 'scope',
            field: 'name',
            operand: term('Tyler', true),
        });
    });

    it('scopes a parenthesized sub-expression', () => {
        expect(parse('name:(NOT "Tyler")')).toEqual({
            type: 'scope',
            field: 'name',
            operand: { type: 'not', operand: term('Tyler', true) },
        });
    });

    it('allows a dotted tag name', () => {
        expect(parse('hours.worked:40')).toEqual({
            type: 'scope',
            field: 'hours.worked',
            operand: term('40'),
        });
    });

    it('does not treat a leading digit as a tag', () => {
        // 12:30 is a time, not a tag named "12".
        expect(parse('12:30')).toEqual(term('12:30'));
    });

    describe('regressions from the implementation this was ported from', () => {
        it('actually applies OR instead of silently meaning AND', () => {
            // The original read tree.operator while the builder wrote
            // tree.operation, so every OR fell through to AND.
            expect(parse('a OR b')).toEqual({
                type: 'or',
                left: term('a'),
                right: term('b'),
            });
        });

        it('parses a group followed by more input', () => {
            // The original threw "Unexpected closing of a group" here, because
            // the group body greedily consumed its own closing parenthesis.
            expect(() => parse('(a AND b) OR c')).not.toThrow();
            expect(parse('(a AND b) OR c')).toEqual({
                type: 'or',
                left: { type: 'and', left: term('a'), right: term('b') },
                right: term('c'),
            });
        });

        it('reports an unclosed group instead of crashing', () => {
            // The original read .term off an undefined token and threw a
            // TypeError.
            expect(() => parse('(a')).toThrow(ParseError);
            expect(() => parse('(a')).toThrow(/Unclosed parenthesis/);
        });
    });

    describe('errors', () => {
        it('rejects a stray closing parenthesis', () => {
            expect(() => parse('a)')).toThrow(/Unmatched closing parenthesis/);
        });

        it('rejects an operator with nothing after it', () => {
            expect(() => parse('a AND')).toThrow(/Expected a search term/);
            expect(() => parse('NOT')).toThrow(/Expected a search term/);
        });

        it('rejects a tag with nothing after it', () => {
            expect(() => parse('name:')).toThrow(/Expected a search term/);
        });

        it('rejects an unclosed quoted string', () => {
            expect(() => parse('"abc')).toThrow(/Unclosed quoted string/);
        });

        it('reports the position of the problem', () => {
            try {
                parse('a b )');
                expect.unreachable('should have thrown');
            } catch (error) {
                expect(error).toBeInstanceOf(ParseError);
                expect((error as ParseError).position).toBe(4);
            }
        });
    });
});

describe('parse edge cases', () => {
    it('rejects an empty group', () => {
        expect(() => parse('()')).toThrow(/Expected a search term/);
    });

    it('rejects a quoted string ending in a dangling escape', () => {
        expect(() => parse('"a\\')).toThrow(/Unclosed quoted string/);
    });

    it('unwraps a redundant group', () => {
        expect(parse('((a))')).toEqual(term('a'));
    });

    it('handles a tag inside a group', () => {
        expect(parse('(name:a)')).toEqual({
            type: 'scope',
            field: 'name',
            operand: term('a'),
        });
    });
});
