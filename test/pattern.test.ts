import { describe, expect, it } from 'vitest';
import { parse } from '../src/parse';
import {
    likePatternFor,
    patternFor,
    regexFor,
    SEPARATORS,
} from '../src/pattern';
import { TermNode } from '../src/types';
import { ASCII, BRACED, endOf, LITERAL, startOf, UNICODE } from './separators';

/** Spelled out once so the expectations below stay readable. */
const START = startOf(LITERAL);
const END = endOf(LITERAL);
const GAP = `[${LITERAL}]+`;
const ANY = `[^${LITERAL}]*`;

function term(
    value: string,
    quoted: boolean,
    openStart: boolean,
    openEnd: boolean,
): TermNode {
    return { type: 'term', value, quoted, openStart, openEnd };
}

/** An unquoted word that ends the query, so it matches a prefix. */
const last = (value: string) => term(value, false, false, true);

/** An unquoted word with another word after it, so it matches a whole word. */
const word = (value: string) => term(value, false, false, false);

const quoted = (value: string) => term(value, true, false, false);

/** A leading wildcard, which opens the start of the match. */
const openLast = (value: string) => term(value, false, true, true);
const openWord = (value: string) => term(value, false, true, false);

describe('patternFor', () => {
    it('gives the last word an implicit trailing wildcard', () => {
        expect(patternFor(last('TES'))).toBe(`${START}TES`);
    });

    it('anchors a word that is not the last one', () => {
        // `FIRST TES` means the whole word FIRST, then anything from TES.
        expect(patternFor(word('FIRST'))).toBe(`${START}FIRST${END}`);
    });

    it('honours an explicit trailing wildcard anywhere in the query', () => {
        // Parsed rather than hand-built, because the parser is what moves an
        // edge wildcard out of the text and into the flags.
        const [first] = [parse('TES* other')] as [{
            type: 'and';
            left: TermNode;
        }];

        expect(patternFor(first.left)).toBe(`${START}TES`);
    });

    it('drops the opening anchor for a leading wildcard', () => {
        expect(patternFor(openLast('EST'))).toBe('EST');
        expect(patternFor(openWord('EST'))).toBe(`EST${END}`);
    });

    it('spans word characters for an interior wildcard', () => {
        expect(patternFor(last('T*T'))).toBe(`${START}T${ANY}T`);
    });

    it('anchors both ends of a quoted term', () => {
        expect(patternFor(quoted('TES'))).toBe(`${START}TES${END}`);
    });

    describe('word characters', () => {
        // The engines disagree about what \w covers -- Node and Redshift
        // include the underscore but not the apostrophe -- so both are named
        // explicitly and every backend matches the same set.
        it('treats an apostrophe as part of the word', () => {
            expect(patternFor(word("don't"))).toBe(`${START}don't${END}`);
        });

        it('treats an underscore as part of the word', () => {
            expect(patternFor(word('snake_case'))).toBe(
                `${START}snake_case${END}`,
            );
        });

        it('does not match a word that merely starts the same', () => {
            // \b would have allowed this, because no engine's \b counts an
            // apostrophe as a word character.
            expect(regexFor(word('don')).test("don't")).toBe(false);
            expect(regexFor(word('snake')).test('snake_case')).toBe(false);
        });
    });

    it('spells the same separators the way each engine reads them', () => {
        expect(SEPARATORS).toEqual({
            literal: LITERAL,
            unicodeEscapes: UNICODE,
            bracedEscapes: BRACED,
            ascii: ASCII,
        });
        expect(patternFor(last('T*T'), SEPARATORS.bracedEscapes)).toBe(
            `${startOf(BRACED)}T[^${BRACED}]*T`,
        );
    });

    it('separates words at punctuation and spaces outside ASCII', () => {
        for (const character of [
            ...'\u00a0\u2003\u200b\u202f\u3000', // spaces
            ...'“”„‘–—…•«»¡¿',
            ...'、。「」【】！？（），：',
        ]) {
            expect(
                regexFor(quoted('a b')).test(`x${character}a${character}b`),
                `U+${character.charCodeAt(0).toString(16)}`,
            ).toBe(true);
        }
    });

    it('keeps other characters outside ASCII in the word', () => {
        // U+200D joins the parts of an emoji, and U+FF21 is a letter.
        for (const character of '’éя本\u200c\u200d\uff21\u0301') {
            expect(
                regexFor(quoted('a')).test(`a${character}`),
                `U+${character.charCodeAt(0).toString(16)}`,
            ).toBe(false);
        }
    });

    it('never sends U+0000, which PostgreSQL and MongoDB reject', () => {
        expect(patternFor(word('a\0b'))).toBe(`${START}a${GAP}b${END}`);
    });

    it('sorts every ASCII character as \\w plus the apostrophe did', () => {
        for (let code = 1; code < 128; code += 1) {
            const character = String.fromCharCode(code);

            expect(
                regexFor(quoted('a')).test(`a${character}`),
                `character ${code}`,
            ).toBe(/[^\w']/.test(character));
        }
    });

    describe('non-word characters separate words', () => {
        // Adapted from the query-parser-lib special-character scenarios.
        const specials = '~`!@#$%^&-+=.,;:?\\/'.split('');

        for (const special of specials) {
            it(`splits on ${JSON.stringify(special)}`, () => {
                expect(patternFor(word(`LEFT${special}RIGHT`))).toBe(
                    `${START}LEFT${GAP}RIGHT${END}`,
                );
            });
        }

        it('keeps a term joined by an apostrophe or underscore whole', () => {
            expect(patternFor(word("LEFT'RIGHT"))).toBe(
                `${START}LEFT'RIGHT${END}`,
            );
            expect(patternFor(word('LEFT_RIGHT'))).toBe(
                `${START}LEFT_RIGHT${END}`,
            );
        });

        it('matches any separator, not just the one that was typed', () => {
            const matches = regexFor(word('CARBONATE-VITAMIN'));

            expect(matches.test('CARBONATE VITAMIN')).toBe(true);
            expect(matches.test('CARBONATE/VITAMIN')).toBe(true);
            expect(matches.test('CARBONATEVITAMIN')).toBe(false);
        });

        it('ignores leading and trailing punctuation', () => {
            expect(patternFor(last('@handle'))).toBe(`${START}handle`);
            expect(patternFor(quoted('(note)'))).toBe(`${START}note${END}`);
        });

        it('treats an asterisk inside quotes as one more separator', () => {
            // "A/*h" looks for the word A followed by the word h.
            expect(patternFor(quoted('A/*h'))).toBe(`${START}A${GAP}h${END}`);
            expect(regexFor(quoted('A/*h')).test('blah Ah blah')).toBe(false);
            expect(regexFor(quoted('A/*h')).test('blah A h blah')).toBe(true);
        });
    });

    it('matches anything for a term with no word characters', () => {
        expect(patternFor(openLast(''))).toBe('');
        expect(patternFor(last('--'))).toBe('');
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

    it('uses no Perl-only syntax', () => {
        // Redshift only enables Perl-compatible matching behind a flag that
        // costs real performance, so the pattern has to stay POSIX-safe.
        const patterns = [
            patternFor(last('TES')),
            patternFor(word('a-b')),
            patternFor(quoted('x y')),
            patternFor(last('T*T')),
        ];

        for (const pattern of patterns) {
            expect(pattern).not.toContain('(?:');
            expect(pattern).not.toContain('\\b');
            expect(pattern).not.toContain('\\W');
        }
    });
});

describe('likePatternFor', () => {
    it('pads a whole word with spaces', () => {
        expect(likePatternFor(word('FIRST'))).toBe('% first %');
    });

    it('leaves the tail open for a prefix', () => {
        expect(likePatternFor(last('TES'))).toBe('% tes%');
    });

    it('leaves the head open for a leading wildcard', () => {
        expect(likePatternFor(openLast('EST'))).toBe('%est%');
    });

    it('turns an interior wildcard into a percent', () => {
        expect(likePatternFor(last('T*T'))).toBe('% t%t%');
    });

    it('joins separated words with a single space', () => {
        expect(likePatternFor(last('CARBONATE-VITAMIN'))).toBe(
            '% carbonate vitamin%',
        );
    });

    it('escapes LIKE metacharacters in the search text', () => {
        expect(likePatternFor(word('a_b'))).toBe('% a!_b %');
    });

    it('matches anything for a term with no word characters', () => {
        expect(likePatternFor(last('--'))).toBe('%');
        expect(likePatternFor(quoted('!!'))).toBe('%');
    });

    it('anchors a quoted phrase at both ends', () => {
        expect(likePatternFor(quoted('New York'))).toBe('% new york %');
    });
});
