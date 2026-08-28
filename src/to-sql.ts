import { Ast, FieldSpec } from './types';
import { PERL_FLAVOR, POSIX_FLAVOR, PatternFlavor, patternFor } from './pattern';
import { UnknownFieldError } from './errors';

export type SqlDialect = 'postgres' | 'mysql' | 'sqlite';

export interface SqlOptions {
    dialect: SqlDialect;

    /**
     * Where numbered placeholders start. Only PostgreSQL numbers them; raise
     * this when splicing the clause into a query that already binds values.
     */
    parameterOffset?: number;

    /** Qualifies any column in the spec that is not already qualified. */
    table?: string;
}

export interface SqlResult {
    /** A boolean expression, ready to drop into a WHERE clause. */
    text: string;
    /** Bind values, in order. Always the regular expression sources. */
    values: string[];
}

interface DialectSpec {
    flavor: PatternFlavor;
    quote(identifier: string): string;
    placeholder(index: number): string;
    match(column: string, placeholder: string): string;
}

function quoteWith(identifier: string, character: string): string {
    return `${character}${identifier.split(character).join(character + character)}${character}`;
}

const DIALECTS: Record<SqlDialect, DialectSpec> = {
    postgres: {
        // PostgreSQL regular expressions are POSIX, where \b is a backspace
        // character rather than a word boundary.
        flavor: POSIX_FLAVOR,
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: (index) => `$${index}`,
        match: (column, placeholder) => `${column} ~* ${placeholder}`,
    },
    mysql: {
        // MySQL 8 matches with ICU, which spells these like Perl does.
        flavor: PERL_FLAVOR,
        quote: (identifier) => quoteWith(identifier, '`'),
        placeholder: () => '?',
        match: (column, placeholder) =>
            `REGEXP_LIKE(${column}, ${placeholder}, 'i')`,
    },
    sqlite: {
        // SQLite has no built-in REGEXP; see sqliteRegexp below.
        flavor: PERL_FLAVOR,
        quote: (identifier) => quoteWith(identifier, '"'),
        placeholder: () => '?',
        match: (column, placeholder) => `${column} REGEXP ${placeholder}`,
    },
};

function knownFields(fields: FieldSpec): string[] {
    return [
        ...new Set([
            ...fields.searchable,
            ...Object.keys(fields.taggable ?? {}),
        ]),
    ];
}

function resolveField(field: string, fields: FieldSpec): string {
    const mapped = fields.taggable?.[field];

    if (mapped !== undefined) {
        return mapped;
    }

    if (fields.searchable.includes(field)) {
        return field;
    }

    throw new UnknownFieldError(field, knownFields(fields));
}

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
    readonly #fields: FieldSpec;
    readonly #offset: number;
    readonly #table: string | undefined;
    readonly values: string[] = [];

    constructor(fields: FieldSpec, options: SqlOptions) {
        this.#dialect = DIALECTS[options.dialect];
        this.#fields = fields;
        this.#offset = options.parameterOffset ?? 1;
        this.#table = options.table;

        if (!this.#dialect) {
            throw new Error(`Unknown SQL dialect "${options.dialect}"`);
        }
    }

    build(node: Ast, scope: string | null): string {
        switch (node.type) {
            case 'term': {
                const pattern = patternFor(node, this.#dialect.flavor);

                if (scope !== null) {
                    return this.#match(scope, pattern);
                }

                const searchable = this.#fields.searchable;

                if (searchable.length === 0) {
                    return 'FALSE';
                }

                if (searchable.length === 1) {
                    return this.#match(searchable[0] as string, pattern);
                }

                return `(${searchable
                    .map((field) => this.#match(field, pattern))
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
     */
    #match(path: string, pattern: string): string {
        const column = columnFor(path, this.#dialect, this.#table);
        const placeholder = this.#dialect.placeholder(
            this.#offset + this.values.length,
        );

        this.values.push(pattern);

        return `COALESCE(${this.#dialect.match(column, placeholder)}, FALSE)`;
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
 * A `null` ast produces `TRUE`, matching everything, which is what an empty
 * query parses to.
 *
 * Throws `UnknownFieldError` when a tag names a field the spec does not
 * declare.
 */
export function toSql(
    ast: Ast | null,
    fields: FieldSpec,
    options: SqlOptions,
): SqlResult {
    if (ast === null) {
        return { text: 'TRUE', values: [] };
    }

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
