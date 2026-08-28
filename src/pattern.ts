import { TermNode } from './types';

/**
 * Both compilers build their matching from this one function, so the
 * JavaScript predicate and the MongoDB filter cannot drift apart. A test can
 * verify the two agree, but only sharing the pattern makes agreement
 * structural.
 *
 * An apostrophe counts as a word character so "don't" stays a single word and
 * a search for `don` does not match it.
 */
const WORD_CHARACTER = /[\w']/;

/**
 * Characters with meaning in a regular expression. `*` is included: the
 * unquoted path splits on it before escaping, so the only `*` that ever
 * reaches here is a literal one inside quotes.
 */
const NEEDS_ESCAPE = /[.*+?^${}()|[\]\\/-]/g;

function escape(text: string): string {
    return text.replace(NEEDS_ESCAPE, '\\$&');
}

function isWordCharacter(character: string | undefined): boolean {
    return character !== undefined && WORD_CHARACTER.test(character);
}

/**
 * A word boundary only works next to a word character. Anchoring `@foo` with a
 * leading `\b` would mean "a word character must precede the @", which never
 * matches at the start of a string, so the anchor is dropped in that case.
 */
function boundaryBefore(text: string): string {
    return isWordCharacter(text[0]) ? '\\b' : '';
}

function boundaryAfter(text: string): string {
    return isWordCharacter(text[text.length - 1]) ? '\\b' : '';
}

/**
 * Build the regular expression source for one term.
 *
 * Unquoted terms carry an implicit trailing wildcard, so `TES` matches TEST.
 * That is the whole reason quoting exists here: `"TES"` is anchored at both
 * ends and matches only the word TES.
 *
 *     TES     ->  \bTES          matches TEST
 *     TES*    ->  \bTES          identical; the trailing * is already implied
 *     *EST    ->  EST            leading wildcard drops the opening anchor
 *     T*T     ->  \bT[\w']*T     an interior wildcard spans word characters
 *     "TES"   ->  \bTES\b        exact word
 *
 * A `*` inside a quoted term is a literal asterisk.
 */
export function patternFor(term: TermNode): string {
    if (term.quoted) {
        const text = term.value;

        return `${boundaryBefore(text)}${escape(text)}${boundaryAfter(text)}`;
    }

    let text = term.value;
    let start = '\\b';

    if (text.startsWith('*')) {
        text = text.slice(1);
        start = '';
    }

    // An unquoted term always ends open, so an explicit trailing wildcard is
    // just the default written out loud.
    if (text.endsWith('*')) {
        text = text.slice(0, -1);
    }

    if (text === '') {
        // `*` alone, or an empty term. Matches anything.
        return '';
    }

    if (start === '\\b') {
        start = boundaryBefore(text);
    }

    const body = text
        .split('*')
        .map((fragment) => escape(fragment))
        .join("[\\w']*");

    return `${start}${body}`;
}

/**
 * The JavaScript form of a term's pattern.
 *
 * The `g` flag is deliberately absent. A global regular expression carries
 * `lastIndex` between calls, so reusing one across rows makes `test` return
 * different answers for identical input.
 */
export function regexFor(term: TermNode): RegExp {
    return new RegExp(patternFor(term), 'i');
}
