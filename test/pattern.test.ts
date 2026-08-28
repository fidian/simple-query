import { describe, expect, it } from 'vitest';
import { patternFor, regexFor } from '../src/pattern';
import { TermNode } from '../src/types';

function bare(value: string): TermNode {
    return { type: 'term', value, quoted: false };
}

function quoted(value: string): TermNode {
    return { type: 'term', value, quoted: true };
}

describe('patternFor', () => {
    it('gives a bare term an implicit trailing wildcard', () => {
        expect(patternFor(bare('TES'))).toBe('\\bTES');
    });

    it('treats an explicit trailing wildcard as the same thing', () => {
        expect(patternFor(bare('TES*'))).toBe('\\bTES');
    });

    it('drops the opening anchor for a leading wildcard', () => {
        expect(patternFor(bare('*EST'))).toBe('EST');
    });

    it('spans word characters for an interior wildcard', () => {
        expect(patternFor(bare('T*T'))).toBe("\\bT[\\w']*T");
    });

    it('anchors both ends of a quoted term', () => {
        expect(patternFor(quoted('TES'))).toBe('\\bTES\\b');
    });

    it('keeps an asterisk literal inside quotes', () => {
        expect(patternFor(quoted('a*b'))).toBe('\\ba\\*b\\b');
    });

    it('escapes regular expression metacharacters', () => {
        expect(patternFor(quoted('a.b+c'))).toBe('\\ba\\.b\\+c\\b');
    });

    it('omits a word boundary next to a non-word character', () => {
        // \b before @ would demand a preceding word character, which never
        // holds at the start of a string.
        expect(patternFor(bare('@handle'))).toBe('@handle');
        expect(patternFor(quoted('(note)'))).toBe('\\(note\\)');
    });

    it('matches anything for a lone wildcard', () => {
        expect(patternFor(bare('*'))).toBe('');
    });
});

describe('regexFor', () => {
    it('is case insensitive', () => {
        expect(regexFor(bare('tes')).test('TEST')).toBe(true);
    });

    it('does not carry lastIndex between calls', () => {
        // A global regular expression would alternate true/false here, which
        // is what the implementation this was ported from did.
        const regex = regexFor(bare('TEST'));

        expect(regex.test('a TEST b')).toBe(true);
        expect(regex.test('a TEST b')).toBe(true);
        expect(regex.test('a TEST b')).toBe(true);
        expect(regex.flags).not.toContain('g');
    });

    it('distinguishes a prefix from a whole word', () => {
        expect(regexFor(bare('TES')).test('TEST')).toBe(true);
        expect(regexFor(quoted('TES')).test('TEST')).toBe(false);
        expect(regexFor(quoted('TES')).test('a TES b')).toBe(true);
    });

    it('does not match a prefix that starts mid-word', () => {
        expect(regexFor(bare('EST')).test('TEST')).toBe(false);
    });
});
