import { TermNode } from './types.js';

/**
 * Every backend builds its matching from this one function, so the JavaScript
 * predicate, the MongoDB filter and the SQL clause cannot drift apart. A test
 * can verify they agree, but only sharing the pattern makes agreement
 * structural.
 */

/**
 * What separates words: every ASCII character other than letters, digits, the
 * underscore and the apostrophe. Anything outside ASCII is a word character.
 *
 * The separators are listed, rather than the word characters, because engines
 * disagree about both `\w` and `\W`. PostgreSQL and MySQL count accented
 * letters as `\w`; JavaScript and MongoDB do not. A list of ASCII
 * characters means the same thing everywhere, and it can be sent to a database
 * that does not store Unicode.
 *
 * The first character is a literal U+0001, because PostgreSQL does not accept
 * U+0000 and engines spell the escapes differently.
 */
const SEPARATORS = '\x01-&(-/:-@\\[-^`{-\x7f';

/** One word character. Understood by JavaScript, PCRE, ICU and POSIX alike. */
const WORD_CLASS = `[^${SEPARATORS}]`;

/** One character that is not a word character. */
const NON_WORD = `[${SEPARATORS}]`;

/**
 * Word boundaries, written out rather than as `\b`. Two reasons, either of
 * which alone would be enough:
 *
 * - `\b` is defined by the engine's own idea of a word character, which never
 *   includes an apostrophe, so `\bdon\b` happily matches "don't".
 * - PostgreSQL and Redshift use POSIX regular expressions, where `\b` is a
 *   **backspace character**. A pattern using it there does not merely behave
 *   differently, it matches nothing.
 *
 * The groups capture rather than using `(?:`. Nothing reads the captures; it
 * is for reach. Non-capturing groups are a Perl extension, and Redshift only
 * enables Perl-compatible matching behind a flag that costs real performance,
 * so the plain form is the one that works everywhere.
 */
const WORD_START = `(^|${NON_WORD})`;
const WORD_END = `(${NON_WORD}|$)`;

/**
 * Runs of non-word characters, which separate the words inside a term. U+0000
 * is added so that it never reaches a database: PostgreSQL and MongoDB reject
 * a pattern that contains it.
 */
const SEPARATOR = new RegExp(`[\\0${SEPARATORS}]+`);

/** Characters with meaning in a regular expression. */
const NEEDS_ESCAPE = /[.*+?^${}()|[\]\\/-]/g;

function escape(text: string): string {
    return text.replace(NEEDS_ESCAPE, '\\$&');
}

/**
 * Turn one stretch of a term into pattern source.
 *
 * Non-word characters inside a term are separators, not literals, so
 * `CARBONATE-VITAMIN` finds "CARBONATE VITAMIN" and "CARBONATE/VITAMIN"
 * equally. Apostrophes and underscores are word characters, so "don't" and
 * `snake_case` each stay a single word.
 *
 * Returns an empty string when the stretch holds no word characters at all.
 */
function words(text: string): string {
    return text
        .split(SEPARATOR)
        .filter((word) => word !== '')
        .map((word) => escape(word))
        .join(`${NON_WORD}+`);
}

/**
 * Build the regular expression source for one term.
 *
 * The last unquoted word in a query carries an implicit trailing wildcard, so
 * `TES` matches TEST. Earlier words do not, because the user finished typing
 * them: in `FIRST TES`, FIRST is a whole word and TES is a prefix.
 *
 * Below, `[^\w_']` stands for the separators and `[\w_']` for the rest.
 *
 *     TES        ->  (^|[^\w_'])TES
 *     FIRST TES  ->  (^|[^\w_'])FIRST([^\w_']|$)   and the above
 *     TES*       ->  (^|[^\w_'])TES      explicit, so a prefix anywhere
 *     *EST       ->  EST                 leading wildcard drops the anchor
 *     T*T        ->  (^|[^\w_'])T[\w_']*T
 *     "TES"      ->  (^|[^\w_'])TES([^\w_']|$)     quoting means whole word
 *
 * A quoted term takes no wildcards: inside quotes a `*` is one more non-word
 * character, so `"A/*h"` looks for the word A followed by the word h.
 */
export function patternFor(term: TermNode): string {
    return build(term, (fragments) => fragments.join(`${WORD_CLASS}*`));
}

/**
 * The same matches as `patternFor`, for engines that backtrack: JavaScript and
 * the PCRE that MongoDB uses.
 *
 * With several interior wildcards, the plain pattern can be retried in every
 * combination, so `a*a*a*a*a*a*b` against a long run of the letter a takes
 * seconds or worse. The first place each middle fragment appears is always good
 * enough, so a lookahead finds it and a backreference consumes it, which gives
 * the engine nothing to retry. POSIX engines have no lookahead and do not need
 * this.
 */
export function backtrackingPatternFor(term: TermNode): string {
    return build(term, (fragments) => {
        const last = fragments.length - 1;
        let group = term.openStart ? 0 : 1;

        return fragments
            .map((fragment, index) => {
                if (index === 0) {
                    return fragment;
                }

                if (index === last) {
                    return `${WORD_CLASS}*${fragment}`;
                }

                group += 1;

                return `(?=(${WORD_CLASS}*?${fragment}))\\${group}`;
            })
            .join('');
    });
}

function build(
    term: TermNode,
    join: (fragments: string[]) => string,
): string {
    if (term.quoted) {
        const body = words(term.value);

        return body === '' ? '' : `${WORD_START}${body}${WORD_END}`;
    }

    const body = join(
        term.value
            .split('*')
            .map((fragment) => words(fragment))
            .filter((fragment) => fragment !== ''),
    );

    if (body === '') {
        // `*` alone, or a term with no word characters in it. Matches
        // anything, so it drops out of an AND without further ceremony.
        return '';
    }

    const start = term.openStart ? '' : WORD_START;
    const end = term.openEnd ? '' : WORD_END;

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
    return new RegExp(backtrackingPatternFor(term), 'i');
}

/**
 * The character that escapes a LIKE metacharacter. Backslash would be the
 * obvious pick, but it is itself an escape inside a MySQL string literal, so
 * `ESCAPE '\\'` and `ESCAPE '\'` would be needed in different dialects. `!` needs
 * no such care and reads the same everywhere.
 */
export const LIKE_ESCAPE = '!';

function escapeLike(text: string): string {
    return text.replace(/[!%_]/g, `${LIKE_ESCAPE}$&`);
}

function likeWords(text: string): string {
    return text
        .split(SEPARATOR)
        .filter((word) => word !== '')
        .map((word) => escapeLike(word))
        .join(' ');
}

/**
 * Build a LIKE pattern for one term, against a column that has been padded
 * with a space at each end.
 *
 *     TES        ->  '% TES%'
 *     FIRST TES  ->  '% FIRST %'   and the above
 *     *EST       ->  '%EST%'
 *     T*T        ->  '% T%T%'
 *     "TES"      ->  '% TES %'
 *
 * **This is an approximation of the regular expression form, not a
 * translation of it.** LIKE has no notion of a word, so a boundary here is a
 * literal space, and `%` spans anything at all rather than word characters.
 * A term next to punctuation therefore behaves differently: `T*n` matches
 * "Thomas TEST Johnson" under LIKE, because `%` crosses the spaces, and does
 * not under the regular expression, because `[\w_']*` cannot.
 *
 * Lowercased, because the engines disagree on whether LIKE folds case:
 * PostgreSQL says no, SQLite says yes for ASCII, MySQL asks the collation. The
 * generated SQL lowercases the column to match.
 */
export function likePatternFor(term: TermNode): string {
    if (term.quoted) {
        const body = likeWords(term.value);

        return (body === '' ? '%' : `% ${body} %`).toLowerCase();
    }

    const body = term.value
        .split('*')
        .map((fragment) => likeWords(fragment))
        .filter((fragment) => fragment !== '')
        .join('%');

    if (body === '') {
        return '%';
    }

    const start = term.openStart ? '%' : '% ';
    const end = term.openEnd ? '%' : ' %';

    return `${start}${body}${end}`.toLowerCase();
}
