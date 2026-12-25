import { describe, expect, it } from 'vitest';
import { parse, toString } from '../src/index';

describe('toString', () => {
    it('renders an empty query as an empty string', () => {
        expect(toString(parse(''))).toBe('');
    });

    it('shows which word grew the trailing wildcard', () => {
        expect(toString(parse('carbonate vitamin'))).toBe(
            '(carbonate AND vitamin*)',
        );
    });

    it('spells out the implicit AND', () => {
        expect(toString(parse('a b c'))).toBe('((a AND b) AND c*)');
    });

    it('makes precedence explicit', () => {
        expect(toString(parse('a OR b AND c'))).toBe('(a OR (b AND c*))');
        expect(toString(parse('(a OR b) AND c'))).toBe('((a OR b) AND c*)');
    });

    it('keeps NOT where it was written rather than pushing it down', () => {
        expect(toString(parse('NOT (x y)'))).toBe('(NOT (x AND y*))');
    });

    it('quotes a quoted term', () => {
        expect(toString(parse('"hello world"'))).toBe('"hello world"');
    });

    it('escapes a quote inside a quoted term', () => {
        expect(toString(parse('"a \\"b\\" c"'))).toBe('"a \\"b\\" c"');
    });

    it('escapes curly double quotes inside a quoted term', () => {
        expect(toString(parse("'a “b” c'"))).toBe('"a \\“b\\” c"');
    });

    it('escapes a backslash inside a quoted term', () => {
        expect(toString(parse('"back\\\\slash"'))).toBe('"back\\\\slash"');
    });

    it('renders a tag', () => {
        expect(toString(parse('name:Tyler'))).toBe('name:Tyler*');
        expect(toString(parse('name:(NOT "Tyler")'))).toBe(
            'name:(NOT "Tyler")',
        );
    });

    it('does not double an explicit wildcard', () => {
        expect(toString(parse('a*'))).toBe('a*');
        expect(toString(parse('a* b'))).toBe('(a* AND b*)');
    });

    describe('round trips', () => {
        const queries = [
            'carbonate vitamin',
            'a b c',
            'a OR b AND c',
            '(a OR b) AND c',
            'NOT (x y)',
            '"hello world"',
            '“hello world”',
            String.raw`'a “b” "c" \\\\ d'`,
            'name:Tyler',
            'name:(NOT "Tyler")',
            'a* b',
            'CARBONATE-VITAMIN other',
            "don't panic",
            '12:30',
            'hours.worked:40',
            'NOT NOT a',
            'a AND (b OR (c AND d))',
            'a:(b:c)',
            'a:(b:(NOT c)) d',
        ];

        for (const query of queries) {
            it(JSON.stringify(query), () => {
                const once = parse(query);
                const rendered = toString(once);

                // Rendering is idempotent, and the rendered form parses to the
                // same tree -- so the standardized text is a faithful stand-in
                // for the query.
                expect(parse(rendered)).toEqual(once);
                expect(toString(parse(rendered))).toBe(rendered);
            });
        }
    });
});
