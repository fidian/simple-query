/**
 * The characters that separate words, spelled out a second time on purpose so
 * that a change to the list in `src` has to be made here as well.
 */
export const ASCII = '\x01-&(-/:-@\\[-^`{-\x7f';

/** PostgreSQL and Redshift have no U+0000 in text and reject it in a pattern. */
const WITH_NUL = '\\x00-&(-/:-@\\[-^`{-\x7f';

/** Written as they are, for JavaScript, MongoDB and SQLite. */
export const LITERAL =
    WITH_NUL +
    '\u0085\u00a0\u00a1\u00ab\u00bb\u00bf\u2000-\u200b\u2010-\u2018\u201a-\u205f' +
    '\u3000-\u3003\u3008-\u3011\u3014\u3015\u30fb\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65';

/** Written as `\u2014`, for PostgreSQL. */
export const UNICODE =
    ASCII +
    String.raw`\u0085\u00a0\u00a1\u00ab\u00bb\u00bf\u2000-\u200b\u2010-\u2018\u201a-\u205f` +
    String.raw`\u3000-\u3003\u3008-\u3011\u3014\u3015\u30fb\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65`;

/** Written as `\x{2014}`, for MySQL and MariaDB. */
export const BRACED =
    WITH_NUL +
    UNICODE.slice(ASCII.length).replace(/\\u0*(\w+)/g, '\\x{$1}');

/** Every character written as `\x{2014}`, for SQL Server. */
export const ALL_BRACED =
    String.raw`\x{0}-\x{26}\x{28}-\x{2f}\x{3a}-\x{40}\x{5b}-\x{5e}\x{60}\x{7b}-\x{7f}` +
    BRACED.slice(WITH_NUL.length);

/** Every character written as `\2014`, for Oracle, and the tab and space twice. */
export const UNISTR =
    String.raw`\0009\0020\0001-\0026\0028-\002f\003a-\0040\005b-\005e\0060\007b-\007f` +
    UNICODE.slice(ASCII.length).replaceAll('\\u', '\\');

export const startOf = (separators: string) => `(^|[${separators}])`;
export const endOf = (separators: string) => `([${separators}]|$)`;
