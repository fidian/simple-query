import { Ast, FieldSpec } from './types';
import { regexFor } from './pattern';
import { UnknownFieldError } from './errors';

export interface PredicateOptions<T> {
    /**
     * What the query may look at. Pass the same spec handed to `toMongo` and
     * the two backends agree: a bare term scans exactly `searchable`, and a tag
     * outside the spec is rejected the same way.
     *
     * Omit it for ad-hoc matching against plain objects, where a bare term
     * scans every top-level string value and any tag is allowed.
     */
    fields?: FieldSpec;

    /**
     * Turns a row into the object that is actually searched. Use it to decide
     * how non-strings read, since a bare term only ever looks at string
     * values:
     *
     *     normalize: (row) => ({
     *         enabled: String(row.enabled),   // false   -> "false"
     *         name: row.name,
     *         prices: row.prices.join(' '),   // [1,2,3] -> "1 2 3"
     *     })
     */
    normalize?: (row: T) => Record<string, unknown>;
}

type Matcher = (record: Record<string, unknown>) => boolean;

function knownFields(fields: FieldSpec): string[] {
    return [
        ...new Set([
            ...fields.searchable,
            ...Object.keys(fields.taggable ?? {}),
        ]),
    ];
}

function resolveField(field: string, fields: FieldSpec | undefined): string {
    if (!fields) {
        return field;
    }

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
 * Walks a dotted path the way MongoDB does, so `hours.worked` means the same
 * thing to both backends.
 */
function valueAt(record: Record<string, unknown>, path: string): unknown {
    if (!path.includes('.')) {
        return record[path];
    }

    let current: unknown = record;

    for (const key of path.split('.')) {
        if (current === null || typeof current !== 'object') {
            return undefined;
        }

        current = (current as Record<string, unknown>)[key];
    }

    return current;
}

function asText(value: unknown): string | null {
    if (typeof value === 'string') {
        return value;
    }

    if (value === null || value === undefined) {
        return null;
    }

    // A tagged term is explicit about what it is looking at, so coercing is
    // helpful rather than surprising. Bare terms stay strings-only.
    if (
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        typeof value === 'bigint'
    ) {
        return String(value);
    }

    if (value instanceof Date) {
        return value.toISOString();
    }

    return null;
}

function compile(
    node: Ast,
    scope: string | null,
    fields: FieldSpec | undefined,
): Matcher {
    switch (node.type) {
        case 'term': {
            // Built once here, not once per row.
            const regex = regexFor(node);

            if (scope !== null) {
                const path = scope;

                return (record) => {
                    const text = asText(valueAt(record, path));

                    return text === null ? false : regex.test(text);
                };
            }

            if (fields) {
                const searchable = fields.searchable;

                return (record) =>
                    searchable.some((path) => {
                        const value = valueAt(record, path);

                        return typeof value === 'string' && regex.test(value);
                    });
            }

            return (record) => {
                for (const value of Object.values(record)) {
                    if (typeof value === 'string' && regex.test(value)) {
                        return true;
                    }
                }

                return false;
            };
        }

        case 'scope':
            return compile(
                node.operand,
                resolveField(node.field, fields),
                fields,
            );

        case 'not': {
            const operand = compile(node.operand, scope, fields);

            return (record) => !operand(record);
        }

        case 'and': {
            const left = compile(node.left, scope, fields);
            const right = compile(node.right, scope, fields);

            return (record) => left(record) && right(record);
        }

        case 'or': {
            const left = compile(node.left, scope, fields);
            const right = compile(node.right, scope, fields);

            return (record) => left(record) || right(record);
        }
    }
}

/**
 * Compile a parsed query into a predicate. A `null` ast matches everything,
 * which is what an empty query parses to.
 */
export function toPredicate<T>(
    ast: Ast | null,
    options: PredicateOptions<T> = {},
): (row: T) => boolean {
    if (ast === null) {
        return () => true;
    }

    const matcher = compile(ast, null, options.fields);
    const normalize = options.normalize;

    return (row: T) => {
        const record = normalize
            ? normalize(row)
            : ((row ?? {}) as Record<string, unknown>);

        return matcher(record);
    };
}
