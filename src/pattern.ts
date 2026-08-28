import { TermNode } from './types';

/**
 * Every backend builds its matching from this one function, so the JavaScript
 * predicate, the MongoDB filter and the SQL clause cannot drift apart. A test
 * can verify they agree, but only sharing the pattern makes agreement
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

/**
 * Regular expression syntax differs between engines in exactly the places this
 * package relies on, so the flavor is explicit rather than assumed.
 */
export interface PatternFlavor {
    /** Asserts the start of a word. */
    wordStart: string;
    /** Asserts the end of a word. */
    wordEnd: string;
    /** A bracket expression matching one word character. */
    wordClass: string;
}

/**
 * JavaScript, PCRE and ICU all spell these the same way, which covers the
 * predicate, MongoDB, MySQL and a SQLite REGEXP implemented in JavaScript.
 */
export const PERL_FLAVOR: PatternFlavor = {
    wordStart: '\\b',
    wordEnd: '\\b',
    wordClass: "[\\w']",
};

/**
 * PostgreSQL's advanced regular expressions are POSIX, not Perl. `\b` there
 * means a **backspace character**, so using it as a word boundary silently
 * matches nothing. `\m` and `\M` are the real word anchors, and they are more
 * precise than `\b` besides: one asserts the start of a word, the other the
 * end.
 */
export const POSIX_FLAVOR: PatternFlavor = {
    wordStart: '\\m',
    wordEnd: '\\M',
    wordClass: "[[:alnum:]_']",
};

function escape(text: string): string {
    return text.replace(NEEDS_ESCAPE, '\\$&');
}

function isWordCharacter(character: string | undefined): boolean {
    return character !== undefined && WORD_CHARACTER.test(character);
}

/**
 * A word anchor only works next to a word character. Anchoring `@foo` with a
 * leading boundary would mean "a word character must precede the @", which
 * never matches at the start of a string, so the anchor is dropped in that
 * case.
 */
function anchorBefore(text: string, flavor: PatternFlavor): string {
    return isWordCharacter(text[0]) ? flavor.wordStart : '';
}

function anchorAfter(text: string, flavor: PatternFlavor): string {
    return isWordCharacter(text[text.length - 1]) ? flavor.wordEnd : '';
}

/**
 * Build the regular expression source for one term.
 *
 * The last unquoted word in a query carries an implicit trailing wildcard, so
 * `TES` matches TEST. Earlier words do not, because the user finished typing
 * them: in `FIRST TES`, FIRST is a whole word and TES is a prefix.
 *
 *     TES        ->  \bTES          last word, so a prefix; matches TEST
 *     FIRST TES  ->  \bFIRST\b and \bTES
 *     TES*       ->  \bTES          explicit, so a prefix anywhere
 *     *EST       ->  EST            leading wildcard drops the opening anchor
 *     T*T        ->  \bT[\w']*T     an interior wildcard spans word characters
 *     "TES"      ->  \bTES\b        quoting always means the whole word
 *
 * A `*` inside a quoted term is a literal asterisk.
 */
export function patternFor(
    term: TermNode,
    flavor: PatternFlavor = PERL_FLAVOR,
): string {
    if (term.quoted) {
        const text = term.value;

        return `${anchorBefore(text, flavor)}${escape(text)}${anchorAfter(text, flavor)}`;
    }

    let text = term.value;
    let openStart = false;

    if (text.startsWith('*')) {
        text = text.slice(1);
        openStart = true;
    }

    let openEnd = term.prefix;

    if (text.endsWith('*')) {
        text = text.slice(0, -1);
        // An explicit wildcard means a prefix wherever it appears, so the
        // written form and the positional flag cannot contradict each other.
        openEnd = true;
    }

    if (text === '') {
        // `*` alone, or an empty term. Matches anything.
        return '';
    }

    const start = openStart ? '' : anchorBefore(text, flavor);
    const end = openEnd ? '' : anchorAfter(text, flavor);
    const body = text
        .split('*')
        .map((fragment) => escape(fragment))
        .join(`${flavor.wordClass}*`);

    return `${start}${body}${end}`;
}

/**
 * The JavaScript form of a term's pattern.
 *
 * The `g` flag is deliberately absent. A global regular expression carries
 * `lastIndex` between calls, so reusing one across rows makes `test` return
 * different answers for identical input.
 */
export function regexFor(term: TermNode): RegExp {
    return new RegExp(patternFor(term, PERL_FLAVOR), 'i');
}
