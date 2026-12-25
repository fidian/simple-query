import { Ast, FieldSpec, TermNode } from './types.js';
import {
    backtrackingPatternFor,
    LIKE_ESCAPE,
    likePatternsFor,
    MARIADB,
    MYSQL,
    ORACLE_SEPARATORS,
    patternFor,
    POSTGRES,
    REDSHIFT,
    SCRIPT,
    SQLSERVER,
    SQLSERVER_SEPARATORS,
} from './pattern.js';
import { resolveField } from './fields.js';

export type SqlDialect =
    | 'postgres'
    | 'cockroachdb'
    | 'redshift'
    | 'mysql'
    | 'mariadb'
    | 'sqlite'
    | 'duckdb'
    | 'sqlserver'
    | 'oracle';

/**
 * How a column is compared against a term.
 *
 * `regexp` is exact and is what the other backends do. `like` is an
 * approximation for engines without a usable regular expression operator, and
 * it does not agree with the others on terms next to punctuation -- see
 * `likePatternFor`.
 */
export type SqlMatching = 'regexp' | 'like';

export interface SqlOptions {
    dialect: SqlDialect;

    /** Defaults to 'regexp'. Oracle only has 'like'. */
    matching?: SqlMatching;

    /**
     * Where numbered placeholders start. PostgreSQL, CockroachDB, Redshift,
     * SQL Server and Oracle number them; raise this when splicing the clause
     * into a query that already binds values.
     */
    parameterOffset?: number;

    /** Qualifies any column in the spec that is not already qualified. */
    table?: string;
}

export interface SqlResult {
    /** A boolean expression, ready to drop into a WHERE clause. */
    text: string;
    /** Bind values, in order. Always the patterns to match. */
    values: string[];
}

/** How an engine writes conditions that hold for every row or for none. */
interface Truth {
    always: string;
    never: string;
    /** The comparison, but false rather than null when the column is null. */
    known(column: string, comparison: string): string;
}

const BOOLEANS: Truth = {
    always: 'TRUE',
    never: 'FALSE',
    known: (_column, comparison) => `COALESCE(${comparison}, FALSE)`,
};

/** SQL Server, and Oracle before 23ai, have conditions but no boolean values. */
const CONDITIONS: Truth = {
    always: '1 = 1',
    never: '1 = 0',
    known: (column, comparison) => `(${column} IS NOT NULL AND ${comparison})`,
};

interface DialectSpec {
    /** Defaults to BOOLEANS. */
    truth?: Truth;
    quote(identifier: string): string;
    placeholder(index: number): string;
    /** Compares without regard to case, whatever the column's collation. */
    regexp(column: string, placeholder: string): string;
    /** Builds the regular expression in the form this engine runs best. */
    pattern(term: TermNode): string;
    /** Wraps a column so it can be compared with LIKE. */
    pad(column: string): string;
}

/**
 * Case folding is explicit rather than left to the engine, because LIKE folds
 * case in SQLite, does not in PostgreSQL, and asks the collation in MySQL.
 * The pattern is lowercased to match.
 */
function likeMatch(dialect: DialectSpec, column: string, placeholder: string) {
    return `LOWER(${dialect.pad(column)}) LIKE ${placeholder} ESCAPE '${LIKE_ESCAPE}'`;
}

function quoteWith(identifier: string, open: string, close = open): string {
    return `${open}${identifier.split(close).join(close + close)}${close}`;
}

/**
 * On a VARCHAR column, SQL Server converts the pattern to the code page of the
 * column. There `日本` becomes `??`, which matches every row, and in some code
 * pages é becomes e. MAX, because a long text is cut off otherwise when the
 * spaces for LIKE are added.
 */
function asNvarchar(column: string): string {
    return `CAST(${column} AS NVARCHAR(MAX))`;
}

/**
 * Oracle's regular expressions try every combination, and have neither a
 * lookahead nor another way to prevent it: a search for `*a*a*b` in one word of
 * 500 letters keeps the server busy for minutes. They also stop at 512 bytes.
 */
function noRegexp(): never {
    throw new Error("The oracle dialect needs matching: 'like'");
}

const DIALECTS: Record<SqlDialect, DialectSpec> = {
    postgres: {
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: (index) => `$${index}`,
        regexp: (column, placeholder) => `${column} ~* ${placeholder}`,
        pattern: (term) => patternFor(term, POSTGRES),
        pad: (column) => `' ' || ${column} || ' '`,
    },
    cockroachdb: {
        // PostgreSQL syntax, but the regular expressions are those of Go,
        // which reject PostgreSQL's escapes. The encoding is always UTF-8.
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: (index) => `$${index}`,
        regexp: (column, placeholder) => `${column} ~* ${placeholder}`,
        pattern: (term) => patternFor(term),
        pad: (column) => `' ' || ${column} || ' '`,
    },
    redshift: {
        // Reached through the PostgreSQL driver, so the placeholders match,
        // but the comparison does not: REGEXP_INSTR takes the case-insensitive
        // flag directly, which is how Redshift is usually written.
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: (index) => `$${index}`,
        regexp: (column, placeholder) =>
            `REGEXP_INSTR(${column}, ${placeholder}, 1, 1, 0, 'i') != 0`,
        pattern: (term) => patternFor(term, REDSHIFT),
        pad: (column) => `' ' || ${column} || ' '`,
    },
    mysql: {
        quote: (identifier) => quoteWith(identifier, '`'),
        placeholder: () => '?',
        regexp: (column, placeholder) =>
            `REGEXP_LIKE(${column}, ${placeholder}, 'i')`,
        pattern: (term) => backtrackingPatternFor(term, MYSQL),
        // MySQL's || is a logical OR unless PIPES_AS_CONCAT is set.
        pad: (column) => `CONCAT(' ', ${column}, ' ')`,
    },
    mariadb: {
        quote: (identifier) => quoteWith(identifier, '`'),
        placeholder: () => '?',
        regexp: (column, placeholder) => `${column} REGEXP ${placeholder}`,
        // MariaDB has no REGEXP_LIKE and so no flag for the case; without
        // `(?i)` the collation of the column would decide. It uses PCRE, so it
        // backtracks.
        pattern: (term) => {
            const pattern = backtrackingPatternFor(term, MARIADB);

            return pattern === '' ? '' : `(?i)${pattern}`;
        },
        pad: (column) => `CONCAT(' ', ${column}, ' ')`,
    },
    duckdb: {
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: () => '?',
        regexp: (column, placeholder) =>
            `REGEXP_MATCHES(${column}, ${placeholder}, 'i')`,
        pattern: (term) => patternFor(term),
        pad: (column) => `' ' || ${column} || ' '`,
    },
    sqlserver: {
        truth: CONDITIONS,
        quote: (identifier) => quoteWith(identifier, '[', ']'),
        placeholder: (index) => `@p${index}`,
        // The list of separators never changes, so it is written in the SQL.
        // SQL Server prepares such a pattern once, but one in a parameter again
        // for each row.
        regexp: (column, placeholder) =>
            `REGEXP_LIKE(REGEXP_REPLACE(${asNvarchar(column)}, N'${SQLSERVER_SEPARATORS}', N' '), ${placeholder}, 'i')`,
        pattern: (term) => patternFor(term, SQLSERVER),
        // The collation is there because others ignore accents, or characters
        // newer than they are, such as emoji.
        pad: (column) =>
            `(N' ' + ${asNvarchar(column)} + N' ') COLLATE Latin1_General_100_BIN2`,
    },
    oracle: {
        truth: CONDITIONS,
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: (index) => `:${index}`,
        regexp: noRegexp,
        pattern: noRegexp,
        // Every run of separators becomes one space, which makes LIKE find the
        // same words as the regular expressions of the others. As a CLOB,
        // because a full VARCHAR2 has no room for the two spaces, and because
        // the settings of the session cannot make LIKE ignore accents in one.
        pad: (column) =>
            `' ' || REGEXP_REPLACE(TO_CLOB(${column}), TO_CHAR(UNISTR('${ORACLE_SEPARATORS}+')), ' ') || ' '`,
    },
    sqlite: {
        // SQLite has no built-in REGEXP; see sqliteRegexp below.
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: () => '?',
        regexp: (column, placeholder) => `${column} REGEXP ${placeholder}`,
        pattern: (term) => backtrackingPatternFor(term, SCRIPT),
        pad: (column) => `' ' || ${column} || ' '`,
    },
};

/**
 * A dotted path is read as a qualified column, so `hours.worked` becomes
 * `"hours"."worked"` rather than one oddly named column. Quoting is by
 * doubling, which makes any identifier safe, but the identifiers here come
 * from the field spec rather than from the query anyway: a tag can only ever
 * select among the fields the caller declared.
 */
function columnFor(
    path: string,
    dialect: DialectSpec,
    table: string | undefined,
): string {
    const parts = path.split('.');

    if (parts.some((part) => part === '')) {
        throw new Error(`Invalid column path "${path}"`);
    }

    if (table !== undefined && parts.length === 1) {
        parts.unshift(table);
    }

    return parts.map((part) => dialect.quote(part)).join('.');
}

class SqlBuilder {
    readonly #dialect: DialectSpec;
    readonly #truth: Truth;
    readonly #fields: FieldSpec;
    readonly #matching: SqlMatching;
    readonly #offset: number;
    readonly #table: string | undefined;
    readonly values: string[] = [];

    constructor(fields: FieldSpec, options: SqlOptions) {
        this.#dialect = DIALECTS[options.dialect];
        this.#fields = fields;
        this.#matching = options.matching ?? 'regexp';
        this.#offset = options.parameterOffset ?? 1;
        this.#table = options.table;

        if (!this.#dialect) {
            throw new Error(`Unknown SQL dialect "${options.dialect}"`);
        }

        this.#truth = this.#dialect.truth ?? BOOLEANS;
    }

    build(node: Ast | null, scope: string | null): string {
        if (node === null) {
            return this.#truth.always;
        }

        switch (node.type) {
            case 'term': {
                const patterns =
                    this.#matching === 'like'
                        ? likePatternsFor(node)
                        : [this.#dialect.pattern(node)];

                if (scope !== null) {
                    return this.#match(scope, patterns);
                }

                const searchable = this.#fields.searchable;

                if (searchable.length === 0) {
                    return this.#truth.never;
                }

                if (searchable.length === 1) {
                    return this.#match(searchable[0] as string, patterns);
                }

                return `(${searchable
                    .map((field) => this.#match(field, patterns))
                    .join(' OR ')})`;
            }

            case 'scope':
                return this.build(
                    node.operand,
                    resolveField(node.field, this.#fields),
                );

            case 'not':
                return `(NOT ${this.build(node.operand, scope)})`;

            case 'and':
                return `(${this.build(node.left, scope)} AND ${this.build(node.right, scope)})`;

            case 'or':
                return `(${this.build(node.left, scope)} OR ${this.build(node.right, scope)})`;
        }
    }

    /**
     * Every comparison is wrapped so it yields true or false and never null.
     *
     * SQL's three-valued logic would otherwise change what NOT means: a null
     * column makes the comparison null, NOT null is null, and the row drops
     * out. Both other backends treat a missing value as "does not match", so
     * negating it has to include that row.
     *
     * One of the patterns has to match.
     */
    #match(path: string, patterns: string[]): string {
        const column = columnFor(path, this.#dialect, this.#table);

        // Any text at all matches. MySQL rejects an empty regular expression.
        if (patterns[0] === '') {
            return `(${column} IS NOT NULL)`;
        }

        const comparisons = patterns.map((pattern) => {
            const placeholder = this.#dialect.placeholder(
                this.#offset + this.values.length,
            );

            this.values.push(pattern);

            return this.#matching === 'like'
                ? likeMatch(this.#dialect, column, placeholder)
                : this.#dialect.regexp(column, placeholder);
        });

        return this.#truth.known(
            column,
            comparisons.length === 1
                ? (comparisons[0] as string)
                : `(${comparisons.join(' OR ')})`,
        );
    }
}

/**
 * Compile a parsed query into a SQL boolean expression plus its bind values.
 *
 * The expression is parameterized: search text is never interpolated into the
 * SQL, and column names come from the field spec rather than from the query.
 *
 *     const { text, values } = toSql(parse('TEST YORK'), fields, {
 *         dialect: 'postgres',
 *     });
 *
 *     client.query(`SELECT * FROM person WHERE ${text}`, values);
 *
 * A `null` ast produces `TRUE`, or `1 = 1`, matching everything, which is what
 * an empty query parses to.
 *
 * Throws `UnknownFieldError` when a tag names a field the spec does not
 * declare, and an error for Oracle without `matching: 'like'`.
 */
export function toSql(
    ast: Ast | null,
    fields: FieldSpec,
    options: SqlOptions,
): SqlResult {
    const builder = new SqlBuilder(fields, options);
    const text = builder.build(ast, null);

    return { text, values: builder.values };
}

/**
 * SQLite ships no REGEXP operator; `x REGEXP y` calls a function the
 * application must supply. Register this one and SQLite matches exactly what
 * `toPredicate` and `toMongo` do, because all three build the same pattern.
 *
 *     const db = new DatabaseSync(':memory:');
 *     db.function('regexp', sqliteRegexp);
 *
 * Returns 1 or 0 rather than a boolean, which is how SQLite spells truth.
 */
export function sqliteRegexp(
    pattern: string | null,
    value: string | null,
): number | null {
    if (pattern === null) {
        return null;
    }

    if (value === null) {
        // Left as null so the COALESCE in the generated SQL is what decides,
        // keeping every dialect on the same path.
        return null;
    }

    return new RegExp(pattern, 'i').test(value) ? 1 : 0;
}
