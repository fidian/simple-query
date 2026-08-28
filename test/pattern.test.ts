import { describe, expect, it } from 'vitest';
import { POSIX_FLAVOR, patternFor, regexFor } from '../src/pattern';
import { TermNode } from '../src/types';

/** An unquoted word that ends the query, so it matches a prefix. */
const last = (value: string): TermNode => ({
    type: 'term',
    value,
    quoted: false,
    prefix: true,
});

/** An unquoted word with another word after it, so it matches a whole word. */
const word = (value: string): TermNode => ({
    type: 'term',
    value,
    quoted: false,
    prefix: false,
});

const quoted = (value: string): TermNode => ({
    type: 'term',
    value,
    quoted: true,
    prefix: false,
});

describe('patternFor', () => {
    it('gives the last word an implicit trailing wildcard', () => {
        expect(patternFor(last('TES'))).toBe('\\bTES');
    });

    it('anchors a word that is not the last one', () => {
        // `FIRST TES` means the whole word FIRST, then anything from TES.
        expect(patternFor(word('FIRST'))).toBe('\\bFIRST\\b');
    });

    it('honours an explicit trailing wildcard anywhere in the query', () => {
        expect(patternFor(word('TES*'))).toBe('\\bTES');
        expect(patternFor(last('TES*'))).toBe('\\bTES');
    });

    it('drops the opening anchor for a leading wildcard', () => {
        expect(patternFor(last('*EST'))).toBe('EST');
        expect(patternFor(word('*EST'))).toBe('EST\\b');
    });

    it('spans word characters for an interior wildcard', () => {
        expect(patternFor(last('T*T'))).toBe("\\bT[\\w']*T");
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

    it('omits a word anchor next to a non-word character', () => {
        // \b before @ would demand a preceding word character, which never
        // holds at the start of a string.
        expect(patternFor(last('@handle'))).toBe('@handle');
        expect(patternFor(quoted('(note)'))).toBe('\\(note\\)');
    });

    it('matches anything for a lone wildcard', () => {
        expect(patternFor(last('*'))).toBe('');
    });
});

describe('patternFor with the POSIX flavor', () => {
    // PostgreSQL reads \b as a backspace character, so a Perl-flavored pattern
    // does not merely behave differently there, it matches nothing.
    it('uses word-start and word-end anchors instead of \\b', () => {
        expect(patternFor(last('TES'), POSIX_FLAVOR)).toBe('\\mTES');
        expect(patternFor(word('TES'), POSIX_FLAVOR)).toBe('\\mTES\\M');
        expect(patternFor(quoted('TES'), POSIX_FLAVOR)).toBe('\\mTES\\M');
    });

    it('spells the word class as a POSIX bracket expression', () => {
        expect(patternFor(last('T*T'), POSIX_FLAVOR)).toBe(
            "\\mT[[:alnum:]_']*T",
        );
    });

    it('escapes metacharacters the same way', () => {
        expect(patternFor(quoted('a.b'), POSIX_FLAVOR)).toBe('\\ma\\.b\\M');
    });
});

describe('regexFor', () => {
    it('is case insensitive', () => {
        expect(regexFor(last('tes')).test('TEST')).toBe(true);
    });

    it('does not carry lastIndex between calls', () => {
        // A global regular expression would alternate true/false here, which
        // is what the implementation this was ported from did.
        const regex = regexFor(last('TEST'));

        expect(regex.test('a TEST b')).toBe(true);
        expect(regex.test('a TEST b')).toBe(true);
        expect(regex.test('a TEST b')).toBe(true);
        expect(regex.flags).not.toContain('g');
    });

    it('distinguishes a prefix from a whole word', () => {
        expect(regexFor(last('TES')).test('TEST')).toBe(true);
        expect(regexFor(word('TES')).test('TEST')).toBe(false);
        expect(regexFor(quoted('TES')).test('TEST')).toBe(false);
        expect(regexFor(quoted('TES')).test('a TES b')).toBe(true);
    });

    it('does not match a prefix that starts mid-word', () => {
        expect(regexFor(last('EST')).test('TEST')).toBe(false);
    });
});
