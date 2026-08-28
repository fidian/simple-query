import { describe, expect, it } from 'vitest';
import { UnknownFieldError, parse, sqliteRegexp, toSql } from '../src/index';
import { FieldSpec } from '../src/types';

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
            '\\mx;',
            '\\mDROP\\M',
            '\\mTABLE\\M',
            '\\mperson\\M',
            '\\-\\-',
        ]);
    });

    it('spreads a bare term across every searchable column', () => {
        const result = toSql(parse('TES'), MANY, { dialect: 'postgres' });

        expect(result.text).toBe(
            '(COALESCE("name" ~* $1, FALSE) OR COALESCE("code" ~* $2, FALSE))',
        );
        expect(result.values).toEqual(['\\mTES', '\\mTES']);
    });

    it('narrows a tagged term to one column', () => {
        expect(toSql(parse('name:TES'), MANY, { dialect: 'postgres' })).toEqual(
            {
                text: 'COALESCE("name" ~* $1, FALSE)',
                values: ['\\mTES'],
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
        expect(result.values).toEqual(['\\ma\\M', '\\mb']);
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
                dialect: 'oracle' as 'sqlite',
            }),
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
        it('uses POSIX word anchors for PostgreSQL', () => {
            // \b is a backspace character in POSIX regular expressions, so a
            // Perl-flavored pattern would match nothing at all here.
            const result = toSql(parse('a b'), ONE, { dialect: 'postgres' });

            expect(result.values).toEqual(['\\ma\\M', '\\mb']);
            expect(result.text).toContain('~*');
        });

        it('uses REGEXP_LIKE and Perl anchors for MySQL', () => {
            const result = toSql(parse('a b'), ONE, { dialect: 'mysql' });

            expect(result.text).toBe(
                "(COALESCE(REGEXP_LIKE(`name`, ?, 'i'), FALSE) AND" +
                    " COALESCE(REGEXP_LIKE(`name`, ?, 'i'), FALSE))",
            );
            expect(result.values).toEqual(['\\ba\\b', '\\bb']);
        });

        it('uses the REGEXP operator for SQLite', () => {
            const result = toSql(parse('a'), ONE, { dialect: 'sqlite' });

            expect(result.text).toBe('COALESCE("name" REGEXP ?, FALSE)');
            expect(result.values).toEqual(['\\ba']);
        });

        it('escapes a backtick inside a MySQL identifier', () => {
            expect(
                toSql(parse('a'), { searchable: ['we`ird'] }, {
                    dialect: 'mysql',
                }).text,
            ).toContain('`we``ird`');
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

            expect(result.values).toEqual(['\\mone\\M', '\\mtwo\\M', '\\mthree']);
            expect(result.text.indexOf('$1')).toBeLessThan(
                result.text.indexOf('$2'),
            );
        });
    });
});

describe('sqliteRegexp', () => {
    it('matches the way the other backends do', () => {
        expect(sqliteRegexp('\\bTES', 'TEST')).toBe(1);
        expect(sqliteRegexp('\\bTES\\b', 'TEST')).toBe(0);
    });

    it('is case insensitive', () => {
        expect(sqliteRegexp('\\btes', 'TEST')).toBe(1);
    });

    it('passes null through so the generated COALESCE decides', () => {
        expect(sqliteRegexp('\\ba', null)).toBeNull();
        expect(sqliteRegexp(null, 'a')).toBeNull();
    });
});

describe('toSql field resolution', () => {
    it('lets a tag name a searchable column with no taggable map', () => {
        expect(toSql(parse('name:x'), ONE, { dialect: 'sqlite' })).toEqual({
            text: 'COALESCE("name" REGEXP ?, FALSE)',
            values: ['\\bx'],
        });
    });
});
