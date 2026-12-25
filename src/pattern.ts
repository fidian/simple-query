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
 * The first character is a literal U+0001, for PostgreSQL and Redshift: they
 * have no U+0000 in text and reject it in a pattern.
 */
const ASCII_SEPARATORS = '\x01-&(-/:-@\\[-^`{-\x7f';

/** With U+0000, for the engines whose text can hold it. */
const ALL_ASCII_SEPARATORS = `\\x00-${ASCII_SEPARATORS.slice(2)}`;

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
    '\u0085\u00a0\u00a1\u00ab\u00bb\u00bf\u2000-\u200b\u2010-\u2018\u201a-\u205f' +
    '\u3000-\u3003\u3008-\u3011\u3014\u3015\u30fb\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65';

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

/** The characters that `caseForms` has something to say about. */
const CASED = /[ks]|[^\0-\x7f]/giu;

/** Every character from one to another. */
function range(from: number, to: number): string {
    return String.fromCharCode(
        ...Array.from({ length: to - from + 1 }, (_, index) => from + index),
    );
}

/**
 * Characters that equal another one without being its direct upper or lower
 * case, such as the long s, the Kelvin sign and the ς at the end of a word. The
 * ranges hold old Cyrillic forms and Greek letters with an iota below.
 */
const OTHER_FORMS =
    'ſ\u212a\u212bẞµςϐϑϴϕϖϰϱϵẛ\u2126\u0345ΐΰǅǈǋǲﬅﬆ' +
    range(0x1c80, 0x1c88) +
    range(0x1f88, 0x1fff);

/**
 * The other characters that may differ from this one only in case, sorted into
 * those that match it and those that do not. What the `iu` flags of JavaScript
 * say decides, because PCRE, ICU and the engines of Go and DuckDB agree.
 */
function caseForms(character: string): { same: string[]; other: string[] } {
    // The lower case of İ is an i and a separate dot.
    const lower = character.toLowerCase().slice(0, character.length);
    const upper = lower.toUpperCase();
    const regex = new RegExp(character, 'iu');
    const forms = [
        ...new Set([
            lower,
            upper,
            upper.toLowerCase(),
            ...(OTHER_FORMS.match(new RegExp(character, 'giu')) ?? []),
        ]),
        // Longer forms, such as SS for ß, are never compared with.
    ].filter((form) => form !== character && [...form].length === 1);

    return {
        same: forms.filter((form) => regex.test(form)),
        other: forms.filter((form) => !regex.test(form)),
    };
}

/**
 * Makes JavaScript match the case forms that the `i` flag misses: `[sſ]`. The
 * `u` flag would do that too, but it makes wildcard searches slower on text that
 * is not Latin, and `sqliteRegexp` would reject patterns of the application's
 * own.
 */
function scriptCharacter(character: string): string {
    const regex = new RegExp(character, 'i');
    const added = caseForms(character).same.filter((form) => !regex.test(form));

    if (added.length === 0) {
        return character;
    }

    // Without the `u` flag, brackets would split a character above U+FFFF.
    return character.length > 1
        ? `(?:${character}|${added.join('|')})`
        : `[${character}${added.join('')}]`;
}

/**
 * Makes PostgreSQL match the same case forms as the others. By itself it
 * compares only with the direct upper and lower case, so σ misses the ς at the
 * end of a word and a database with the C locale misses É for é. Those forms
 * are added: `[é\u00c9]`. It also lets ı match I, and İ match i, which a
 * lookahead takes out: `(?![iI])İ`.
 *
 * The character itself is not escaped, because `\u` means Unicode only in some
 * database encodings, while the server converts the character to any of them.
 * The exceptions are the curly apostrophe, which phones type, and the emoji and
 * others above U+FFFF: few of those encodings have them, and the server
 * rejects a character that its encoding does not have.
 */
function postgresCharacter(character: string): string {
    const { same, other } = caseForms(character);
    const write = (forms: string[]) =>
        forms.join('').replace(NON_ASCII, unicodeEscape);
    // The operator itself matches k with K, but not the Kelvin sign with k. It
    // replaces a title case letter by its other forms, unless it is in a range.
    const added =
        write(same.filter((form) => character > '\x7f' || form > '\x7f')) +
        [character, ...same]
            .filter((form) => /[ǅǈǋǲ]/.test(form))
            .map((form) => `${unicodeEscape(form)}-${unicodeEscape(form)}`)
            .join('');
    const written =
        character === '’' || character.length > 1
            ? unicodeEscape(character)
            : character;

    return (
        (other.length === 0 ? '' : `(?![${write(other)}])`) +
        (added === '' ? written : `[${written}${added}]`)
    );
}

/**
 * MySQL uses ICU, which lets one character match several: ß matches "ss", ﬃ
 * matches "ffi" and ᾳ matches "αι". That does not happen to a letter in brackets
 * with its other case, nor to one that is compared exactly.
 */
function mysqlCharacter(character: string): string {
    const { same } = caseForms(character);

    if (same.length > 0) {
        const forms = [character, ...same].join('');

        return `[${forms.replace(NON_ASCII, bracedEscape)}]`;
    }

    return character === 'ʼ' ||
        character.toUpperCase().length > character.length ||
        character.toLowerCase().length > character.length
        ? `(?-i:${bracedEscape(character)})`
        : bracedEscape(character);
}

/**
 * Replaces each match, but works out each different character only once: it
 * takes a regular expression or two, and a search can be long.
 */
function replaceEach(
    text: string,
    pattern: RegExp,
    write: (character: string) => string,
): string {
    const known = new Map<string, string>();

    return text.replace(pattern, (character) => {
        let written = known.get(character);

        if (written === undefined) {
            written = write(character);
            known.set(character, written);
        }

        return written;
    });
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
    separators: ALL_ASCII_SEPARATORS + OTHER_SEPARATORS,
    word: escape,
};

/** For the regular expressions of JavaScript, which SQLite uses as well. */
export const SCRIPT: Spelling = {
    separators: PLAIN.separators,
    word: (word) => replaceEach(escape(word), CASED, scriptCharacter),
};

export const POSTGRES: Spelling = {
    separators:
        ASCII_SEPARATORS + OTHER_SEPARATORS.replace(NON_ASCII, unicodeEscape),
    word: (word) => replaceEach(escape(word), CASED, postgresCharacter),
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
        ALL_ASCII_SEPARATORS +
        OTHER_SEPARATORS.replace(NON_ASCII, bracedEscape),
    word: (word) => escape(word).replace(NON_ASCII, bracedEscape),
};

/**
 * As for MariaDB, but the ASCII letters that ICU could join into one character
 * go in brackets as well; see `mysqlCharacter`.
 */
export const MYSQL: Spelling = {
    separators: MARIADB.separators,
    word: (word) =>
        replaceEach(
            escape(word).replace(
                /[sf](?=[sfilt])|[a-z](?=[^\0-\x7f])/gi,
                '[$&]',
            ),
            NON_ASCII,
            mysqlCharacter,
        ),
};

/**
 * The separators with every character written as an escape, so that they can be
 * part of the SQL itself. The hyphens left over are those of the ranges.
 */
function escapedSeparators(
    first: string,
    write: (character: string) => string,
): string {
    return `${first}${ASCII_SEPARATORS.slice(1)}${OTHER_SEPARATORS}`
        .replace('\\', '')
        .replace(/[^-]/g, write);
}

/**
 * SQL Server replaces every separator by a space before it compares, because it
 * accepts patterns of up to 4,000 characters, and a phrase that repeats the
 * list is longer. This is the pattern for that; `SQLSERVER` is the spelling for
 * the text after it.
 */
export const SQLSERVER_SEPARATORS = `[${escapedSeparators('\0', bracedEscape)}]`;

/**
 * The same for Oracle, which compares with LIKE after that. Written for its
 * UNISTR, because its regular expressions have no escapes. They cannot hold
 * U+0000 either. The tab and the space are there twice: most European sort
 * orders (NLS_SORT) leave them out of the range.
 */
export const ORACLE_SEPARATORS = `[${escapedSeparators(
    '\t \x01',
    (character) =>
        `\\${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
)}]`;

export const SQLSERVER: Spelling = {
    separators: ' ',
    word: escape,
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

/** Runs of non-word characters, which separate the words inside a term. */
const SEPARATOR = new RegExp(`[${PLAIN.separators}]+`);

/**
 * The words of one stretch of a term. Half of a surrogate pair is not a
 * character; databases reject it or store U+FFFD in its place.
 */
function split(text: string): string[] {
    return text
        .toWellFormed()
        .split(SEPARATOR)
        .filter((word) => word !== '');
}

/**
 * Whether a term is more than the databases accept. MongoDB is the strictest: it
 * limits the size of a pattern, and each step from one word to the next, with
 * or without a wildcard, repeats the list of separators. A shorter way to write
 * the pattern would fail on long runs of spaces in the text.
 */
export function isTooLong(text: string): boolean {
    return text.length > 1000 || split(text).length > 100;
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
function words(text: string, spelling: Spelling): string {
    return split(text)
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
        // With an open start the first fragment can be anywhere in a word. It
        // is looked for once from the start of each word; otherwise `*a*x`
        // would read the rest of a long word again from every a in it.
        const floats = term.openStart && last > 0;
        let group = term.openStart && !floats ? 0 : 1;

        return `${floats ? wordStart(spelling.separators) : ''}${fragments
            .map((fragment, index) => {
                if (index === 0 && !floats) {
                    return fragment;
                }

                if (index === last) {
                    return `${wordClass}*${fragment}`;
                }

                group += 1;

                return `(?=(${wordClass}*?${fragment}))\\${group}`;
            })
            .join('')}`;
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
    return new RegExp(backtrackingPatternFor(term, SCRIPT), 'i');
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
    return split(text)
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

/**
 * Every LIKE pattern that a term needs: usually one, but two when it has a Σ, ς
 * or İ, because databases do not agree on their lower case. PostgreSQL with an
 * ICU locale does the same as JavaScript, which makes ς of the Σ at the end of a
 * word, and an i with a separate dot of İ. Most others make σ and i.
 */
export function likePatternsFor(term: TermNode): string[] {
    const value = term.value.replace(/[Σς]/g, 'σ').replace(/İ/g, 'i');

    return [
        ...new Set([likePatternFor(term), likePatternFor({ ...term, value })]),
    ];
}
