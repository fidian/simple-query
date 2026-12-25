import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { UnknownFieldError, parse, sqliteRegexp, toSql } from '../src/index';
import { SqlDialect } from '../src/to-sql';
import { FieldSpec } from '../src/types';
import {
    ALL_BRACED,
    ASCII,
    BRACED,
    endOf,
    LITERAL,
    startOf,
    UNICODE,
    UNISTR,
} from './separators';

const START = startOf(LITERAL);
const END = endOf(LITERAL);
const PG_START = startOf(UNICODE);
const PG_END = endOf(UNICODE);
/** With the long s, which every other database finds by itself. */
const PG_S = '[s\\u017f]';
const PG_BIG_S = '[S\\u017f]';

const MSSQL_TEXT = `REGEXP_REPLACE(CAST([name] AS NVARCHAR(MAX)), N'[${ALL_BRACED}]', N' ')`;
const ORACLE_TEXT = `LOWER(' ' || REGEXP_REPLACE(TO_CLOB("name"), TO_CHAR(UNISTR('[${UNISTR}]+')), ' ') || ' ')`;

const ONE: FieldSpec = { searchable: ['name'] };
const MANY: FieldSpec = {
    searchable: ['name', 'code'],
    taggable: { name: 'name', code: 'code', worked: 'hours.worked' },
};

describe('toSql', () => {
    it('matches everything for an empty query', () => {
        expect(toSql(parse(''), MANY, { dialect: 'postgres' })).toEqual({
            text: 'TRUE',
            values: [],
        });
    });

    it('writes conditions where there are no boolean values', () => {
        const none = { searchable: [] };

        for (const dialect of ['sqlserver', 'oracle'] as const) {
            expect(toSql(null, ONE, { dialect }).text).toBe('1 = 1');
            expect(toSql(parse('NOT a'), none, { dialect, matching: 'like' })).toEqual({
                text: '(NOT 1 = 0)',
                values: [],
            });
        }
    });

    it('matches nothing when there is nothing to search', () => {
        expect(
            toSql(parse('anything'), { searchable: [] }, { dialect: 'sqlite' }),
        ).toEqual({ text: 'FALSE', values: [] });
    });

    it('parameterizes the search text rather than interpolating it', () => {
        const result = toSql(parse('x; DROP TABLE person --'), ONE, {
            dialect: 'postgres',
        });

        // Every word became a bind value; none of it reached the SQL text.
        expect(result.text).not.toContain('DROP');
        expect(result.text).not.toContain('person');
        expect(result.text).not.toContain('--');
        expect(result.values).toEqual([
            `${PG_START}x${PG_END}`,
            `${PG_START}DROP${PG_END}`,
            `${PG_START}TABLE${PG_END}`,
            `${PG_START}per${PG_S}on${PG_END}`,
        ]);
    });

    it('does not send an empty regular expression, which MySQL rejects', () => {
        expect(toSql(parse('*'), ONE, { dialect: 'mysql' })).toEqual({
            text: '(`name` IS NOT NULL)',
            values: [],
        });
    });

    it('spreads a bare term across every searchable column', () => {
        const result = toSql(parse('TES'), MANY, { dialect: 'postgres' });

        expect(result.text).toBe(
            '(COALESCE("name" ~* $1, FALSE) OR COALESCE("code" ~* $2, FALSE))',
        );
        expect(result.values).toEqual([`${PG_START}TE${PG_BIG_S}`, `${PG_START}TE${PG_BIG_S}`]);
    });

    it('narrows a tagged term to one column', () => {
        expect(toSql(parse('name:TES'), MANY, { dialect: 'postgres' })).toEqual(
            {
                text: 'COALESCE("name" ~* $1, FALSE)',
                values: [`${PG_START}TE${PG_BIG_S}`],
            },
        );
    });

    it('reads a dotted path as a qualified column', () => {
        // Nested to MongoDB, but table-and-column to SQL.
        expect(
            toSql(parse('worked:40'), MANY, { dialect: 'postgres' }).text,
        ).toBe('COALESCE("hours"."worked" ~* $1, FALSE)');
    });

    it('qualifies unqualified columns with the table option', () => {
        expect(
            toSql(parse('name:a'), MANY, {
                dialect: 'postgres',
                table: 'person',
            }).text,
        ).toBe('COALESCE("person"."name" ~* $1, FALSE)');
    });

    it('starts numbering where the caller asks', () => {
        const result = toSql(parse('a b'), ONE, {
            dialect: 'postgres',
            parameterOffset: 5,
        });

        expect(result.text).toBe(
            '(COALESCE("name" ~* $5, FALSE) AND COALESCE("name" ~* $6, FALSE))',
        );
        expect(result.values).toEqual([`${PG_START}a${PG_END}`, `${PG_START}b`]);
    });

    it('escapes a quote inside an identifier', () => {
        expect(
            toSql(parse('a'), { searchable: ['we"ird'] }, {
                dialect: 'postgres',
            }).text,
        ).toBe('COALESCE("we""ird" ~* $1, FALSE)');
    });

    it('rejects an empty path segment', () => {
        expect(() =>
            toSql(parse('a'), { searchable: ['bad.'] }, { dialect: 'sqlite' }),
        ).toThrow(/Invalid column path/);
    });

    it('rejects a tag outside the spec', () => {
        expect(() =>
            toSql(parse('bogus:x'), MANY, { dialect: 'sqlite' }),
        ).toThrow(UnknownFieldError);
    });

    it('rejects an unknown dialect', () => {
        expect(() =>
            toSql(parse('a'), ONE, {
                dialect: 'access' as 'sqlite',
            }),
        ).toThrow(/Unknown SQL dialect/);
        // An empty search must not hide the mistake by matching every row.
        expect(() =>
            toSql(null, ONE, { dialect: 'access' as 'sqlite' }),
        ).toThrow(/Unknown SQL dialect/);
    });

    describe('null safety', () => {
        it('wraps every comparison so it is never null', () => {
            // Without this, a null column makes the comparison null, NOT null
            // is null, and the row silently drops out of a negated search --
            // where the other two backends would include it.
            expect(toSql(parse('NOT a'), ONE, { dialect: 'sqlite' }).text).toBe(
                '(NOT COALESCE("name" REGEXP ?, FALSE))',
            );
        });
    });

    describe('dialects', () => {
        it('uses the POSIX match operator for PostgreSQL', () => {
            const result = toSql(parse('a b'), ONE, { dialect: 'postgres' });

            expect(result.text).toContain('~*');
            expect(result.values).toEqual([`${PG_START}a${PG_END}`, `${PG_START}b`]);
        });

        it('uses REGEXP_INSTR for Redshift, with PostgreSQL placeholders', () => {
            // Redshift is reached through the PostgreSQL driver, so the
            // placeholders match even though the comparison does not.
            expect(toSql(parse('a'), ONE, { dialect: 'redshift' })).toEqual({
                text: "COALESCE(REGEXP_INSTR(\"name\", $1, 1, 1, 0, 'i') != 0, FALSE)",
                values: [`${startOf(ASCII)}a`],
            });
        });

        it('uses REGEXP_LIKE for MySQL', () => {
            expect(toSql(parse('a'), ONE, { dialect: 'mysql' })).toEqual({
                text: "COALESCE(REGEXP_LIKE(`name`, ?, 'i'), FALSE)",
                values: [`${startOf(BRACED)}a`],
            });
        });

        it('uses the REGEXP operator for MariaDB', () => {
            // `(?i)` because the operator has no flag and would otherwise ask
            // the collation of the column.
            expect(toSql(parse('a'), ONE, { dialect: 'mariadb' })).toEqual({
                text: 'COALESCE(`name` REGEXP ?, FALSE)',
                values: [`(?i)${startOf(BRACED)}a`],
            });
            expect(toSql(parse('*'), ONE, { dialect: 'mariadb' })).toEqual({
                text: '(`name` IS NOT NULL)',
                values: [],
            });
        });

        it('gives MySQL and MariaDB, which backtrack, the safe form', () => {
            // MySQL reports a timeout for a hostile query otherwise.
            for (const dialect of ['mysql', 'mariadb'] as const) {
                expect(
                    toSql(parse('a*b*c'), ONE, { dialect }).values[0],
                    dialect,
                ).toContain('\\2');
            }
        });

        it('uses the PostgreSQL operator for CockroachDB', () => {
            // With the characters themselves: it rejects `\u2014`.
            expect(
                toSql(parse('a b'), ONE, { dialect: 'cockroachdb' }),
            ).toEqual({
                text: '(COALESCE("name" ~* $1, FALSE) AND COALESCE("name" ~* $2, FALSE))',
                values: [`${START}a${END}`, `${START}b`],
            });
        });

        it('uses REGEXP_MATCHES for DuckDB', () => {
            expect(toSql(parse('a'), ONE, { dialect: 'duckdb' })).toEqual({
                text: "COALESCE(REGEXP_MATCHES(\"name\", ?, 'i'), FALSE)",
                values: [`${START}a`],
            });
        });

        it('uses REGEXP_LIKE for SQL Server, after replacing separators', () => {
            expect(
                toSql(parse('NOT "a-b" *c*d'), ONE, { dialect: 'sqlserver' }),
            ).toEqual({
                text:
                    `((NOT ([name] IS NOT NULL AND REGEXP_LIKE(${MSSQL_TEXT}, @p1, 'i')))` +
                    ` AND ([name] IS NOT NULL AND REGEXP_LIKE(${MSSQL_TEXT}, @p2, 'i')))`,
                values: ['(^|[ ])a[ ]+b([ ]|$)', 'c[^ ]*d'],
            });
        });

        it('keeps the longest terms short enough for SQL Server', () => {
            // It accepts 4,000 characters.
            for (const joint of [' ', '*']) {
                const term = Array(100).fill('abcdefghi').join(joint);
                const query = joint === ' ' ? `"${term}"` : `*${term}`;
                const [pattern] = toSql(parse(query), ONE, {
                    dialect: 'sqlserver',
                }).values;

                expect(pattern?.length).toBeLessThan(2000);
            }
        });

        it('refuses the regular expressions of Oracle', () => {
            // They try every combination, so a search could block the server.
            expect(() =>
                toSql(parse('a'), ONE, { dialect: 'oracle' }),
            ).toThrow("The oracle dialect needs matching: 'like'");
        });

        it('writes nothing but ASCII in the SQL', () => {
            for (const dialect of ['sqlserver', 'oracle'] as const) {
                expect(
                    toSql(parse('日本 “é”'), ONE, { dialect, matching: 'like' }).text,
                    dialect,
                ).toMatch(/^[ -~]+$/);
            }

            expect(MSSQL_TEXT).toMatch(/^[ -~]+$/);
        });

        it('gives CockroachDB and DuckDB the plain form', () => {
            // Their engines do not backtrack and have no lookahead.
            for (const dialect of ['cockroachdb', 'duckdb'] as const) {
                expect(
                    toSql(parse('a*b*c'), ONE, { dialect }).values,
                    dialect,
                ).toEqual([`${START}a[^${LITERAL}]*b[^${LITERAL}]*c`]);
            }
        });

        it('writes the search text the way each database needs it', () => {
            const spelled = Object.fromEntries(
                (
                    [
                        'postgres',
                        'redshift',
                        'mysql',
                        'mariadb',
                        'cockroachdb',
                        'duckdb',
                        'sqlite',
                        'sqlserver',
                    ] as const
                ).map((dialect) => [
                    dialect,
                    toSql(parse('*ß*'), ONE, { dialect }).values[0],
                ]),
            );

            expect(spelled).toEqual({
                postgres: '[ß\\u1e9e]',
                redshift: 'ß',
                mysql: '[\\x{df}\\x{1e9e}]',
                mariadb: '(?i)\\x{df}',
                cockroachdb: 'ß',
                duckdb: 'ß',
                sqlite: '[ßẞ]',
                sqlserver: 'ß',
            });
        });

        it('uses the REGEXP operator for SQLite', () => {
            expect(toSql(parse('a'), ONE, { dialect: 'sqlite' })).toEqual({
                text: 'COALESCE("name" REGEXP ?, FALSE)',
                values: [`${START}a`],
            });
        });

        it('escapes a backtick inside a MySQL identifier', () => {
            expect(
                toSql(parse('a'), { searchable: ['we`ird'] }, {
                    dialect: 'mysql',
                }).text,
            ).toContain('`we``ird`');
        });

        it('escapes a closing bracket inside a SQL Server identifier', () => {
            expect(
                toSql(parse('a'), { searchable: ['dbo.we[i]rd'] }, {
                    dialect: 'sqlserver',
                }).text,
            ).toContain('CAST([dbo].[we[i]]rd] AS');
        });

        it('starts numbering where the caller asks, in every dialect', () => {
            for (const [dialect, placeholder] of [
                ['sqlserver', '@p5'],
                ['oracle', ':5'],
            ] as const) {
                expect(
                    toSql(parse('a'), ONE, {
                        dialect,
                        matching: 'like',
                        parameterOffset: 5,
                    }).text,
                ).toContain(` LIKE ${placeholder} ESCAPE`);
            }
        });

        it('sends the same pattern to every dialect, spelled its way', () => {
            const spellings = {
                postgres: UNICODE,
                cockroachdb: LITERAL,
                redshift: ASCII,
                mysql: BRACED,
                mariadb: BRACED,
                sqlite: LITERAL,
                duckdb: LITERAL,
                sqlserver: ' ',
            } as const;

            for (const [dialect, sep] of Object.entries(spellings)) {
                expect(
                    toSql(parse('a-b c'), ONE, {
                        dialect: dialect as SqlDialect,
                    }).values.map((value) => value.replace('(?i)', '')),
                    dialect,
                ).toEqual([
                    `${startOf(sep)}a[${sep}]+b${endOf(sep)}`,
                    `${startOf(sep)}c`,
                ]);
            }
        });

        it('sends only ASCII where the database may not use Unicode', () => {
            // A PostgreSQL database with LATIN1 encoding rejects a pattern
            // that holds a curly quote, even when the search is plain ASCII.
            for (const dialect of [
                'postgres',
                'redshift',
                'mysql',
                'mariadb',
            ] as const) {
                expect(
                    toSql(parse('a-b c*d'), ONE, { dialect }).values.join(''),
                    dialect,
                ).toMatch(/^[\x01-\x7f]+$/);
            }
        });
    });

    describe('LIKE matching', () => {
        it('pads the column and folds case explicitly', () => {
            // LIKE folds case in SQLite, not in PostgreSQL, and by collation
            // in MySQL, so neither side is left to the engine.
            expect(
                toSql(parse('a'), ONE, {
                    dialect: 'postgres',
                    matching: 'like',
                }),
            ).toEqual({
                text: `COALESCE(LOWER(' ' || "name" || ' ') LIKE $1 ESCAPE '!', FALSE)`,
                values: ['% a%'],
            });
        });

        it('uses CONCAT where || is a logical OR', () => {
            for (const dialect of ['mysql', 'mariadb'] as const) {
                expect(
                    toSql(parse('a'), ONE, { dialect, matching: 'like' }).text,
                ).toBe(
                    "COALESCE(LOWER(CONCAT(' ', `name`, ' ')) LIKE ? ESCAPE '!', FALSE)",
                );
            }
        });

        it('ignores the collation of a SQL Server column', () => {
            // An older one sees an emoji as nothing at all, and NVARCHAR(MAX)
            // because a long text is cut off otherwise.
            expect(
                toSql(parse('a'), ONE, {
                    dialect: 'sqlserver',
                    matching: 'like',
                }),
            ).toEqual({
                text: "([name] IS NOT NULL AND LOWER((N' ' + CAST([name] AS NVARCHAR(MAX)) + N' ') COLLATE Latin1_General_100_BIN2) LIKE @p1 ESCAPE '!')",
                values: ['% a%'],
            });
        });

        it('replaces the separators in Oracle', () => {
            expect(
                toSql(parse('"a_b, c"'), ONE, {
                    dialect: 'oracle',
                    matching: 'like',
                }),
            ).toEqual({
                text: `("name" IS NOT NULL AND ${ORACLE_TEXT} LIKE :1 ESCAPE '!')`,
                values: ['% a!_b c %'],
            });
        });

        it('binds both lower cases of a letter that databases disagree on', () => {
            expect(
                toSql(parse('"ΣΟΦΟΣ" b'), MANY, {
                    dialect: 'postgres',
                    matching: 'like',
                    table: 'p',
                    parameterOffset: 3,
                }).values,
            ).toEqual(
                ['% σοφος %', '% σοφοσ %', '% σοφος %', '% σοφοσ %', '% b%', '% b%'],
            );
            expect(
                toSql(parse('NOT "İ"'), ONE, {
                    dialect: 'postgres',
                    matching: 'like',
                }),
            ).toEqual({
                text: `(NOT COALESCE((LOWER(' ' || "name" || ' ') LIKE $1 ESCAPE '!' OR LOWER(' ' || "name" || ' ') LIKE $2 ESCAPE '!'), FALSE))`,
                values: ['% i\u0307 %', '% i %'],
            });
            expect(
                toSql(parse('"ς"'), ONE, {
                    dialect: 'oracle',
                    matching: 'like',
                }).text,
            ).toBe(
                `("name" IS NOT NULL AND (${ORACLE_TEXT} LIKE :1 ESCAPE '!' OR ${ORACLE_TEXT} LIKE :2 ESCAPE '!'))`,
            );
        });

        it('finds Greek and Turkish capitals however LOWER writes them', () => {
            const lowers = {
                // PostgreSQL with an ICU locale.
                icu: (text: string) => text.toLowerCase(),
                // Oracle, SQL Server, MySQL and most other PostgreSQL databases.
                simple: (text: string) =>
                    text.replace(/Σ/g, 'σ').replace(/İ/g, 'i').toLowerCase(),
            };

            for (const [name, lower] of Object.entries(lowers)) {
                const db = new DatabaseSync(':memory:');

                db.function('lower', (text) => lower(text as string));

                const finds = (query: string, row: string) => {
                    const { text, values } = toSql(parse(query), ONE, {
                        dialect: 'sqlite',
                        matching: 'like',
                    });

                    return db
                        .prepare(`SELECT ${text} AS found FROM (SELECT ? AS name)`)
                        .get(...values, row)?.['found'];
                };

                for (const [query, row] of [
                    ['"ΣΟΦΟΣ"', 'ΣΟΦΟΣ'],
                    ['"ΣΟΦΟΣ"', 'σοφος'],
                    ['"σοφος"', 'ΣΟΦΟΣ'],
                    ['ΣΟΦΟΣ', 'ΣΟΦΟΣ'],
                    ['ΣΟΦΟΣ', 'ΣΟΦΟΣΑ'],
                    ['"ΟΔΟΣ ΣΟΦΟΣ"', 'Η ΟΔΟΣ ΣΟΦΟΣ Α'],
                    ['İstanbul', 'İstanbul'],
                    ['"İSTANBUL"', 'İstanbul'],
                ] as const) {
                    expect(finds(query, row), `${name} ${query} ${row}`).toBe(1);
                }

                expect(finds('"ΣΟΦΟΣ"', 'ΣΟΦΟ')).toBe(0);
            }
        });

        it('anchors a word with spaces and opens a prefix', () => {
            expect(
                toSql(parse('FIRST TES'), ONE, {
                    dialect: 'sqlite',
                    matching: 'like',
                }).values,
            ).toEqual(['% first %', '% tes%']);
        });

        it('pads with || for the relatives of PostgreSQL', () => {
            for (const [dialect, placeholder] of [
                ['redshift', '$1'],
                ['cockroachdb', '$1'],
                ['duckdb', '?'],
            ] as const) {
                expect(
                    toSql(parse('a'), ONE, { dialect, matching: 'like' }).text,
                ).toBe(
                    `COALESCE(LOWER(' ' || "name" || ' ') LIKE ${placeholder} ESCAPE '!', FALSE)`,
                );
            }
        });

        it('escapes LIKE metacharacters in the search text', () => {
            expect(
                toSql(parse('a_b other'), ONE, {
                    dialect: 'sqlite',
                    matching: 'like',
                }).values[0],
            ).toBe('% a!_b %');
        });
    });

    describe('boolean structure', () => {
        it('parenthesizes AND, OR and NOT', () => {
            expect(
                toSql(parse('a OR b AND c'), ONE, { dialect: 'sqlite' }).text,
            ).toBe(
                '(COALESCE("name" REGEXP ?, FALSE) OR' +
                    ' (COALESCE("name" REGEXP ?, FALSE) AND' +
                    ' COALESCE("name" REGEXP ?, FALSE)))',
            );
        });

        it('keeps values in placeholder order', () => {
            const result = toSql(parse('one two three'), ONE, {
                dialect: 'postgres',
            });

            expect(result.values).toEqual([
                `${PG_START}one${PG_END}`,
                `${PG_START}two${PG_END}`,
                `${PG_START}three`,
            ]);
            expect(result.text.indexOf('$1')).toBeLessThan(
                result.text.indexOf('$2'),
            );
        });
    });
});

describe('sqliteRegexp', () => {
    it('matches the way the other backends do', () => {
        expect(sqliteRegexp(`${START}TES`, 'TEST')).toBe(1);
        expect(sqliteRegexp(`${START}TES${END}`, 'TEST')).toBe(0);
    });

    it('matches the same case forms as the predicate', () => {
        const [pattern] = toSql(parse('Kelvins'), ONE, {
            dialect: 'sqlite',
        }).values;

        expect(sqliteRegexp(pattern as string, '\u212aelvinſ')).toBe(1);
    });

    it('accepts patterns of the application that the u flag rejects', () => {
        expect(sqliteRegexp('a\\-b', 'A-B')).toBe(1);
    });

    it('is case insensitive', () => {
        expect(sqliteRegexp(`${START}tes`, 'TEST')).toBe(1);
    });

    it('passes null through so the generated COALESCE decides', () => {
        expect(sqliteRegexp(`${START}a`, null)).toBeNull();
        expect(sqliteRegexp(null, 'a')).toBeNull();
    });
});

describe('toSql field resolution', () => {
    it('lets a tag name a searchable column with no taggable map', () => {
        expect(toSql(parse('name:x'), ONE, { dialect: 'sqlite' })).toEqual({
            text: 'COALESCE("name" REGEXP ?, FALSE)',
            values: [`${START}x`],
        });
    });
});
