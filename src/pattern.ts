import { TermNode } from './types.js';

/**
 * Every backend builds its matching from this one function, so the JavaScript
 * predicate, the MongoDB filter and the SQL clause cannot drift apart. A test
 * can verify they agree, but only sharing the pattern makes agreement
 * structural.
 */

/**
 * The ASCII characters that separate words: all of them other than letters,
 * digits, the underscore and the apostrophe.
 *
 * The separators are listed, rather than the word characters, because engines
 * disagree about both `\w` and `\W`. PostgreSQL and MySQL count accented
 * letters as `\w`; JavaScript and MongoDB do not. A list means the same thing
 * everywhere.
 *
 * The first character is a literal U+0001, because PostgreSQL does not accept
 * U+0000 and engines spell the escapes differently.
 */
const ASCII_SEPARATORS = '\x01-&(-/:-@\\[-^`{-\x7f';

/**
 * The characters outside ASCII that separate words: special spaces, long
 * dashes, curly double quotes, the opening single quote and other general
 * punctuation, and Chinese, Japanese and full-width punctuation. Every other
 * character outside ASCII is a word character.
 *
 * U+2019 is left out because it is also the apostrophe in "don’t", and U+200C
 * and U+200D because they join the characters of one word or emoji.
 */
const OTHER_SEPARATORS =
    '\u00a0\u00a1\u00ab\u00bb\u00bf\u2000-\u200b\u2010-\u2018\u201a-\u205f' +
    '\u3000-\u3003\u3008-\u3011\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65';

/** Characters with meaning in a regular expression. */
const NEEDS_ESCAPE = /[.*+?^${}()|[\]\\/-]/g;

/** A whole character outside ASCII, including those above U+FFFF. */
const NON_ASCII = /[^\0-\x7f]/gu;

function escape(text: string): string {
    return text.replace(NEEDS_ESCAPE, '\\$&');
}

/** `\u2014`, or `\U0001f600` above U+FFFF. */
function unicodeEscape(character: string): string {
    const code = (character.codePointAt(0) as number).toString(16);

    return code.length > 4
        ? `\\U${code.padStart(8, '0')}`
        : `\\u${code.padStart(4, '0')}`;
}

/** `\x{2014}` */
function bracedEscape(character: string): string {
    return `\\x{${(character.codePointAt(0) as number).toString(16)}}`;
}

/** Second lower case letters: the upper case of ς is Σ, and that of Σ is σ. */
const SECOND_LOWER = [...'µςϐϑϕϖϰϱϵẛι'];

/**
 * Makes PostgreSQL match the same upper and lower case forms of a character as
 * JavaScript. By itself it compares only with the direct upper and lower case,
 * so σ misses the ς at the end of a word and a database with the C locale
 * misses É for é. Those forms are added: `[é\u00c9]`. It also lets ı match I,
 * and İ match i, which a lookahead takes out: `(?![i])İ`.
 *
 * The character itself is not escaped, because `\u` means Unicode only in some
 * database encodings, while the server converts the character to any of them.
 * The exceptions are the curly apostrophe, which phones type, and the emoji and
 * others above U+FFFF: few of those encodings have them, and the server
 * rejects a character that its encoding does not have.
 */
function postgresCharacter(character: string): string {
    if (character === '’' || character.length > 1) {
        return unicodeEscape(character);
    }

    const upper = character.toUpperCase();
    const same = new RegExp(character, 'i');
    const forms = new Set([
        // The lower case of İ is an i and a separate dot.
        character.toLowerCase().charAt(0),
        upper,
        upper.toLowerCase(),
        ...SECOND_LOWER.filter((form) => form.toUpperCase() === upper),
    ]);
    let added = '';
    let removed = '';

    forms.delete(character);

    for (const form of forms) {
        // Longer forms, such as SS for ß, are never compared with.
        if (form.length === 1) {
            const written = form.replace(NON_ASCII, unicodeEscape);

            if (same.test(form)) {
                added += written;
            } else {
                removed += written;
            }
        }
    }

    return (
        (removed === '' ? '' : `(?![${removed}])`) +
        (added === '' ? character : `[${character}${added}]`)
    );
}

/** How a pattern is written for one engine. */
export interface Spelling {
    /**
     * The characters that separate words, for use inside brackets. They are the
     * same for every engine but Redshift; only the way they are written
     * differs. A database or connection that does not use Unicode fails on a
     * pattern that holds the characters themselves, even when the search is
     * plain ASCII.
     */
    separators: string;
    /** Writes one word of the search text. */
    word(word: string): string;
}

/** Everything as it is, for engines that always use Unicode. */
export const PLAIN: Spelling = {
    separators: ASCII_SEPARATORS + OTHER_SEPARATORS,
    word: escape,
};

export const POSTGRES: Spelling = {
    separators:
        ASCII_SEPARATORS + OTHER_SEPARATORS.replace(NON_ASCII, unicodeEscape),
    word: (word) => escape(word).replace(NON_ASCII, postgresCharacter),
};

/** Only ASCII separators, because no other spelling was tried on Redshift. */
export const REDSHIFT: Spelling = {
    separators: ASCII_SEPARATORS,
    word: escape,
};

/**
 * ASCII only. On a latin1 connection `日本` itself arrives as `??`, which is a
 * valid pattern that matches every row, and a latin1 column rejects it.
 */
export const MARIADB: Spelling = {
    separators:
        ASCII_SEPARATORS + OTHER_SEPARATORS.replace(NON_ASCII, bracedEscape),
    word: (word) => escape(word).replace(NON_ASCII, bracedEscape),
};

/**
 * As for MariaDB, but MySQL uses ICU, where "ss" and ß match each other, and so
 * do "ffi" and the single character ﬃ. That does not happen to a letter in
 * brackets.
 */
export const MYSQL: Spelling = {
    separators: MARIADB.separators,
    word: (word) =>
        escape(word)
            .replace(/[sf](?=[sfilt])|[ßẞ]/gi, '[$&]')
            .replace(NON_ASCII, bracedEscape),
};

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
function wordStart(separators: string): string {
    return `(^|[${separators}])`;
}

function wordEnd(separators: string): string {
    return `([${separators}]|$)`;
}

/**
 * Runs of non-word characters, which separate the words inside a term. U+0000
 * is added so that it never reaches a database: PostgreSQL and MongoDB reject
 * a pattern that contains it.
 */
const SEPARATOR = new RegExp(`[\\0${PLAIN.separators}]+`);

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
function words(text: string, spelling: Spelling): string {
    return text
        .split(SEPARATOR)
        .filter((word) => word !== '')
        .map((word) => spelling.word(word))
        .join(`[${spelling.separators}]+`);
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
export function patternFor(
    term: TermNode,
    spelling: Spelling = PLAIN,
): string {
    return build(term, spelling, (fragments) =>
        fragments.join(`[^${spelling.separators}]*`),
    );
}

/**
 * The same matches as `patternFor`, for engines that backtrack: JavaScript and
 * the PCRE that MongoDB and MariaDB use, and the ICU of MySQL.
 *
 * With several interior wildcards, the plain pattern can be retried in every
 * combination, so `a*a*a*a*a*a*b` against a long run of the letter a takes
 * seconds or worse. The first place each middle fragment appears is always good
 * enough, so a lookahead finds it and a backreference consumes it, which gives
 * the engine nothing to retry. POSIX engines have no lookahead and do not need
 * this.
 */
export function backtrackingPatternFor(
    term: TermNode,
    spelling: Spelling = PLAIN,
): string {
    return build(term, spelling, (fragments) => {
        const wordClass = `[^${spelling.separators}]`;
        const last = fragments.length - 1;
        let group = term.openStart ? 0 : 1;

        return fragments
            .map((fragment, index) => {
                if (index === 0) {
                    return fragment;
                }

                if (index === last) {
                    return `${wordClass}*${fragment}`;
                }

                group += 1;

                return `(?=(${wordClass}*?${fragment}))\\${group}`;
            })
            .join('');
    });
}

function build(
    term: TermNode,
    spelling: Spelling,
    join: (fragments: string[]) => string,
): string {
    const { separators } = spelling;

    if (term.quoted) {
        const body = words(term.value, spelling);

        return body === ''
            ? ''
            : `${wordStart(separators)}${body}${wordEnd(separators)}`;
    }

    const body = join(
        term.value
            .split('*')
            .map((fragment) => words(fragment, spelling))
            .filter((fragment) => fragment !== ''),
    );

    if (body === '') {
        // `*` alone, or a term with no word characters in it. Matches
        // anything, so it drops out of an AND without further ceremony.
        return '';
    }

    const start = term.openStart ? '' : wordStart(separators);
    const end = term.openEnd ? '' : wordEnd(separators);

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
