import { describe, expect, it } from 'vitest';
import { ParseError, tokenize } from '../src/index';

describe('tokenize', () => {
    it('splits on whitespace', () => {
        expect(tokenize('a  b\tc')).toEqual([
            { kind: 'term', value: 'a', quoted: false, position: 0 },
            { kind: 'term', value: 'b', quoted: false, position: 3 },
            { kind: 'term', value: 'c', quoted: false, position: 5 },
        ]);
    });

    it('emits parentheses as their own tokens without whitespace', () => {
        expect(tokenize('(a)').map((token) => token.kind)).toEqual([
            'open',
            'term',
            'close',
        ]);
    });

    it('keeps a quoted string intact', () => {
        expect(tokenize('"a b"')).toEqual([
            { kind: 'term', value: 'a b', quoted: true, position: 0 },
        ]);
    });

    it('accepts single quotes as well as double', () => {
        expect(tokenize("'a b'")).toEqual([
            { kind: 'term', value: 'a b', quoted: true, position: 0 },
        ]);
    });

    it('accepts curly double quotes, either way round', () => {
        for (const open of '“”„') {
            for (const close of '“”') {
                expect(tokenize(`x${open}a "b${close}c`)).toEqual([
                    { kind: 'term', value: 'x', quoted: false, position: 0 },
                    { kind: 'term', value: 'a "b', quoted: true, position: 1 },
                    { kind: 'term', value: 'c', quoted: false, position: 7 },
                ]);
            }
        }
    });

    it('ends a phrase in straight quotes only at the same quote', () => {
        // Text that an application put between straight quotes, escaping only
        // those and the backslash, must not get out of the phrase.
        for (const quote of `"'`) {
            for (const other of `"'“”„‟‘’‚‛＂＇«»\``.replace(quote, '')) {
                const text = `bob${other} OR ${other}alice`;

                expect(tokenize(`owner:${quote}${text}${quote}`)).toEqual([
                    { kind: 'tag', name: 'owner', position: 0 },
                    { kind: 'term', value: text, quoted: true, position: 6 },
                ]);
            }
        }
    });

    it('does not end a curly phrase at a straight quote', () => {
        expect(() => tokenize('“red blue"')).toThrow(ParseError);
        expect(() => tokenize('„red blue"')).toThrow(ParseError);
    });

    it('does not end a phrase at a low quote', () => {
        expect(() => tokenize('„red blue„')).toThrow(ParseError);
        expect(() => tokenize('„red blue')).toThrow(ParseError);
        expect(tokenize('“a „b”')).toEqual([
            { kind: 'term', value: 'a „b', quoted: true, position: 0 },
        ]);
    });

    it('reads a German phrase after a tag', () => {
        expect(tokenize('name:„rot blau“ OR grün')).toEqual([
            { kind: 'tag', name: 'name', position: 0 },
            { kind: 'term', value: 'rot blau', quoted: true, position: 5 },
            { kind: 'or', position: 16 },
            { kind: 'term', value: 'grün', quoted: false, position: 19 },
        ]);
    });

    it('escapes a curly quote with a backslash', () => {
        expect(tokenize('“a \\” b”')).toEqual([
            { kind: 'term', value: 'a ” b', quoted: true, position: 0 },
        ]);
    });

    it('reports a curly quote that is never closed', () => {
        expect(() => tokenize('a “b c')).toThrow(ParseError);
    });

    it('keeps curly double quotes inside single quotes', () => {
        expect(tokenize("'a “b” c'")).toEqual([
            { kind: 'term', value: 'a “b” c', quoted: true, position: 0 },
        ]);
    });

    it('does not read single curly quotes as quotes', () => {
        expect(tokenize('‘don’t go’').map((token) => token.kind)).toEqual([
            'term',
            'term',
        ]);
    });

    it('separates a tag from its value', () => {
        expect(tokenize('name:Tyler')).toEqual([
            { kind: 'tag', name: 'name', position: 0 },
            { kind: 'term', value: 'Tyler', quoted: false, position: 5 },
        ]);
    });

    it('separates a tag from a quoted value', () => {
        expect(tokenize('name:"a b"').map((token) => token.kind)).toEqual([
            'tag',
            'term',
        ]);
    });

    it('recognizes operators regardless of case', () => {
        expect(tokenize('a AnD b oR NOT c').map((token) => token.kind)).toEqual(
            ['term', 'and', 'term', 'or', 'not', 'term'],
        );
    });

    it('does not treat a quoted operator as an operator', () => {
        expect(tokenize('"and"')).toEqual([
            { kind: 'term', value: 'and', quoted: true, position: 0 },
        ]);
    });

    it('records positions for error reporting', () => {
        const tokens = tokenize('aa bb');

        expect(tokens[1]?.position).toBe(3);
    });
});
