/**
 * The characters that separate words, spelled out a second time on purpose so
 * that a change to the list in `src` has to be made here as well.
 */
export const ASCII = '\x01-&(-/:-@\\[-^`{-\x7f';

/** Written as they are, for JavaScript, MongoDB and SQLite. */
export const LITERAL =
    ASCII +
    '\u00a0\u00a1\u00ab\u00bb\u00bf\u2000-\u200b\u2010-\u2018\u201a-\u205f' +
    '\u3000-\u3003\u3008-\u3011\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65';

/** Written as `\u2014`, for PostgreSQL. */
export const UNICODE =
    ASCII +
    String.raw`\u00a0\u00a1\u00ab\u00bb\u00bf\u2000-\u200b\u2010-\u2018\u201a-\u205f` +
    String.raw`\u3000-\u3003\u3008-\u3011\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65`;

/** Written as `\x{2014}`, for MySQL and MariaDB. */
export const BRACED = UNICODE.replace(/\\u0*(\w+)/g, '\\x{$1}');

export const startOf = (separators: string) => `(^|[${separators}])`;
export const endOf = (separators: string) => `([${separators}]|$)`;
