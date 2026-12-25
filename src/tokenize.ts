import { ParseError } from './errors.js';

export type Token =
    | { kind: 'term'; value: string; quoted: boolean; position: number }
    | { kind: 'tag'; name: string; position: number }
    | { kind: 'and'; position: number }
    | { kind: 'or'; position: number }
    | { kind: 'not'; position: number }
    | { kind: 'open'; position: number }
    | { kind: 'close'; position: number };

const WHITESPACE = ' \n\r\t\f\v';

/**
 * What starts a phrase, and what ends it. Phones and word processors turn
 * straight quotes into curly ones, and do not always turn the first one the
 * right way, so either curly double quote starts a phrase and either ends it.
 * The low one only starts a phrase: „German“ ends with the quote that starts an
 * “English” one, and „Polish” with the other.
 *
 * A straight quote is only ended by the same one. An application that puts text
 * into a query escapes just the quote it uses, and a phrase that ended at
 * another character would let the rest of that text change the query. The
 * single curly quotes are not included, because U+2019 is also an apostrophe.
 */
const QUOTES: ReadonlyMap<string, string> = new Map([
    ['"', '"'],
    ["'", "'"],
    ['\u201c', '\u201c\u201d'],
    ['\u201d', '\u201c\u201d'],
    ['\u201e', '\u201c\u201d'],
]);

/**
 * Ends a bare word. Double quotes stop one too, so `name:"a b"` splits cleanly,
 * but the apostrophe in "don't" does not.
 */
const TERMINATORS = `${WHITESPACE}()${[...QUOTES.keys()].join('').replace("'", '')}`;

/**
 * A tag name, followed by the colon that marks it. Anchored with the sticky
 * flag so it only ever matches at the cursor.
 *
 * Requiring a leading letter or underscore keeps `12:30` a plain term rather
 * than a tag named "12". Dots are allowed so a caller can expose a nested path
 * such as `hours.worked`.
 */
const TAG = /[A-Za-z_][A-Za-z0-9_.]*:/y;

function readQuoted(
    query: string,
    start: number,
    closing: string,
): { value: string; next: number } {
    let position = start + 1;
    let value = '';

    while (position < query.length) {
        const character = query.charAt(position);

        if (closing.includes(character)) {
            return { value, next: position + 1 };
        }

        if (character === '\\') {
            // A backslash escapes the next character and is itself dropped, so
            // \" is a quote and \\ is a backslash.
            position += 1;

            if (position >= query.length) {
                break;
            }

            value += query.charAt(position);
            position += 1;
            continue;
        }

        value += character;
        position += 1;
    }

    throw new ParseError('Unclosed quoted string', query, start);
}

function readBareWord(
    query: string,
    start: number,
): { value: string; next: number } {
    let position = start;
    let value = '';

    while (
        position < query.length &&
        TERMINATORS.indexOf(query.charAt(position)) === -1
    ) {
        value += query.charAt(position);
        position += 1;
    }

    return { value, next: position };
}

function keywordFor(value: string): 'and' | 'or' | 'not' | null {
    switch (value.toLowerCase()) {
        case 'and':
            return 'and';

        case 'or':
            return 'or';

        case 'not':
            return 'not';

        default:
            return null;
    }
}

export function tokenize(query: string): Token[] {
    const tokens: Token[] = [];
    let position = 0;

    while (position < query.length) {
        const character = query.charAt(position);

        if (WHITESPACE.indexOf(character) !== -1) {
            position += 1;
            continue;
        }

        if (character === '(') {
            tokens.push({ kind: 'open', position });
            position += 1;
            continue;
        }

        if (character === ')') {
            tokens.push({ kind: 'close', position });
            position += 1;
            continue;
        }

        const closing = QUOTES.get(character);

        if (closing !== undefined) {
            const start = position;
            const quoted = readQuoted(query, position, closing);
            tokens.push({
                kind: 'term',
                value: quoted.value,
                quoted: true,
                position: start,
            });
            position = quoted.next;
            continue;
        }

        TAG.lastIndex = position;
        const tag = TAG.exec(query);

        if (tag) {
            tokens.push({
                kind: 'tag',
                name: tag[0].slice(0, -1),
                position,
            });
            position = TAG.lastIndex;
            continue;
        }

        const start = position;
        const bare = readBareWord(query, position);

        if (bare.value === '') {
            // Nothing consumed and nothing matched above; this cannot happen
            // for any input the branches cover, but looping forever if it did
            // would be worse than a clear error.
            throw new ParseError('Unexpected character', query, position);
        }

        position = bare.next;
        const keyword = keywordFor(bare.value);

        if (keyword) {
            tokens.push({ kind: keyword, position: start });
            continue;
        }

        tokens.push({
            kind: 'term',
            value: bare.value,
            quoted: false,
            position: start,
        });
    }

    return tokens;
}
