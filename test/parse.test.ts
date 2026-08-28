import { describe, expect, it } from 'vitest';
import { ParseError, parse } from '../src/index';
import { Ast } from '../src/types';

/** An unquoted word that ends the query, so it matches a prefix. */
const last = (value: string): Ast => ({
    type: 'term',
    value,
    quoted: false,
    openStart: false,
    openEnd: true,
});

/** An unquoted word with another word after it, so it matches a whole word. */
const word = (value: string): Ast => ({
    type: 'term',
    value,
    quoted: false,
    openStart: false,
    openEnd: false,
});

/** A quoted term, which never grows a wildcard. */
const phrase = (value: string): Ast => ({
    type: 'term',
    value,
    quoted: true,
    openStart: false,
    openEnd: false,
});

describe('parse', () => {
    it('returns null for an empty query', () => {
        expect(parse('')).toBeNull();
        expect(parse('   \t\n ')).toBeNull();
    });

    it('reads a bare term', () => {
        expect(parse('hello')).toEqual(last('hello'));
    });

    it('reads a quoted term', () => {
        expect(parse('"hello world"')).toEqual(phrase('hello world'));
    });

    it('unescapes inside a quoted term', () => {
        expect(parse('"a \\"b\\" c"')).toEqual(phrase('a "b" c'));
        expect(parse('"back\\\\slash"')).toEqual(phrase('back\\slash'));
    });

    it('joins adjacent terms with an implicit AND', () => {
        expect(parse('a b')).toEqual({
            type: 'and',
            left: word('a'),
            right: last('b'),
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
            left: word('a'),
            right: { type: 'and', left: word('b'), right: last('c') },
        });
    });

    it('binds NOT tighter than AND', () => {
        expect(parse('NOT a b')).toEqual({
            type: 'and',
            left: { type: 'not', operand: word('a') },
            right: last('b'),
        });
    });

    it('builds a scope for a tag', () => {
        expect(parse('name:Tyler')).toEqual({
            type: 'scope',
            field: 'name',
            operand: last('Tyler'),
        });
    });

    it('scopes a quoted value', () => {
        expect(parse('name:"Tyler"')).toEqual({
            type: 'scope',
            field: 'name',
            operand: phrase('Tyler'),
        });
    });

    it('scopes a parenthesized sub-expression', () => {
        expect(parse('name:(NOT "Tyler")')).toEqual({
            type: 'scope',
            field: 'name',
            operand: { type: 'not', operand: phrase('Tyler') },
        });
    });

    it('allows a dotted tag name', () => {
        expect(parse('hours.worked:40')).toEqual({
            type: 'scope',
            field: 'hours.worked',
            operand: last('40'),
        });
    });

    it('does not treat a leading digit as a tag', () => {
        // 12:30 is a time, not a tag named "12".
        expect(parse('12:30')).toEqual(last('12:30'));
    });

    describe('the trailing wildcard is positional', () => {
        it('gives it to the last word only', () => {
            // "FIRST TES" is treated as "FIRST TES*".
            expect(parse('FIRST TES')).toEqual({
                type: 'and',
                left: word('FIRST'),
                right: last('TES'),
            });
        });

        it('follows the query text, not the tree shape', () => {
            // c is last in the query even though the group parses first.
            expect(parse('(a OR b) c')).toEqual({
                type: 'and',
                left: { type: 'or', left: word('a'), right: word('b') },
                right: last('c'),
            });
        });

        it('marks a word inside a group when it ends the query', () => {
            expect(parse('a (b OR c)')).toEqual({
                type: 'and',
                left: word('a'),
                right: { type: 'or', left: word('b'), right: last('c') },
            });
        });

        it('gives it to a tagged value that ends the query', () => {
            expect(parse('a name:Tes')).toEqual({
                type: 'and',
                left: word('a'),
                right: {
                    type: 'scope',
                    field: 'name',
                    operand: last('Tes'),
                },
            });
        });

        it('skips a trailing quoted term, leaving no word wildcarded', () => {
            expect(parse('a "b"')).toEqual({
                type: 'and',
                left: word('a'),
                right: phrase('b'),
            });
        });

        it('keeps an explicit wildcard on an earlier word', () => {
            // The wildcard moves out of the text and into the flag, so `a*`
            // and a final `a` produce the same node.
            expect(parse('a* b')).toEqual({
                type: 'and',
                left: last('a'),
                right: last('b'),
            });
        });

        it('moves a leading wildcard into a flag too', () => {
            expect(parse('*a b')).toEqual({
                type: 'and',
                left: { ...word('a'), openStart: true },
                right: last('b'),
            });
        });
    });

    describe('regressions from the implementation this was ported from', () => {
        it('actually applies OR instead of silently meaning AND', () => {
            // The original read tree.operator while the builder wrote
            // tree.operation, so every OR fell through to AND.
            expect(parse('a OR b')).toEqual({
                type: 'or',
                left: word('a'),
                right: last('b'),
            });
        });

        it('parses a group followed by more input', () => {
            // The original threw "Unexpected closing of a group" here, because
            // the group body greedily consumed its own closing parenthesis.
            expect(() => parse('(a AND b) OR c')).not.toThrow();
            expect(parse('(a AND b) OR c')).toEqual({
                type: 'or',
                left: { type: 'and', left: word('a'), right: word('b') },
                right: last('c'),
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

    describe('edge cases', () => {
        it('rejects an empty group', () => {
            expect(() => parse('()')).toThrow(/Expected a search term/);
        });

        it('rejects a quoted string ending in a dangling escape', () => {
            expect(() => parse('"a\\')).toThrow(/Unclosed quoted string/);
        });

        it('unwraps a redundant group', () => {
            expect(parse('((a))')).toEqual(last('a'));
        });

        it('handles a tag inside a group', () => {
            expect(parse('(name:a)')).toEqual({
                type: 'scope',
                field: 'name',
                operand: last('a'),
            });
        });
    });
});
