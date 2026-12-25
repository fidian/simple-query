import { Ast, FieldSpec } from './types.js';
import { regexFor } from './pattern.js';
import { resolveField } from './fields.js';

export interface PredicateOptions<T> {
    /**
     * What the query may look at. Pass the same spec handed to `toMongo` and
     * the two backends agree: a bare term scans exactly `searchable`, and a tag
     * outside the spec is rejected the same way.
     *
     * Omit it for ad-hoc matching against plain objects, where a bare term
     * scans every top-level string or list of strings and any tag is allowed.
     */
    fields?: FieldSpec;

    /**
     * Turns a row into the object that is actually searched. Use it to decide
     * how non-strings read, since a bare term only ever looks at strings
     * and lists of strings:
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

/** Where a walk has been: for each place in the path, the values seen there. */
type Visited = Map<number, Set<unknown>>;

/**
 * Whether any value at the end of a dotted path passes the test. Walks the path
 * the way MongoDB does, so `hours.worked` means the same thing to both
 * backends: in a list, the next key is looked up in each object the list holds,
 * and a number also picks one entry. A list inside a list is not searched, not
 * even when a number picks it.
 *
 * A number leads to the same object in two ways, so on nested lists the work
 * would double at every step without a record of what has been visited.
 */
function someAt(
    value: unknown,
    keys: readonly string[],
    index: number,
    test: (value: unknown) => boolean,
    visited?: Visited,
): boolean {
    const key = keys[index];

    if (key === undefined) {
        return test(value);
    }

    if (value === null || typeof value !== 'object') {
        return false;
    }

    if (visited) {
        const seen = visited.get(index) ?? new Set();

        if (seen.has(value)) {
            return false;
        }

        visited.set(index, seen.add(value));
    }

    if (Array.isArray(value)) {
        let next = visited;

        if (/^(0|[1-9]\d*)$/.test(key)) {
            const picked: unknown = value[Number(key)];
            const isInnerList =
                Array.isArray(picked) && index === keys.length - 1;

            next ??= new Map();

            if (!isInnerList && someAt(picked, keys, index + 1, test, next)) {
                return true;
            }
        }

        return value.some(
            (entry) =>
                !Array.isArray(entry) &&
                someAt(entry, keys, index, test, next),
        );
    }

    return someAt(
        (value as Record<string, unknown>)[key],
        keys,
        index + 1,
        test,
        visited,
    );
}

/**
 * Tests text, or each text in a list on its own, so that a phrase never spans
 * two entries. Anything else in the list is skipped, as MongoDB does.
 */
function testText(regex: RegExp, value: unknown): boolean {
    return Array.isArray(value)
        ? value.some((entry) => typeof entry === 'string' && regex.test(entry))
        : typeof value === 'string' && regex.test(value);
}

/**
 * The text of a number, boolean or date. Other values are returned unchanged.
 */
function coerce(value: unknown): unknown {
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
        // toISOString throws for an invalid date.
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }

    return value;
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
                const keys = scope.split('.');
                const test = (value: unknown) => testText(regex, coerce(value));

                return (record) => someAt(record, keys, 0, test);
            }

            if (fields) {
                const searchable = fields.searchable.map((path) =>
                    path.split('.'),
                );
                const test = (value: unknown) => testText(regex, value);

                return (record) =>
                    searchable.some((keys) => someAt(record, keys, 0, test));
            }

            return (record) =>
                Object.values(record).some((value) => testText(regex, value));
        }

        case 'scope':
            return compile(
                node.operand,
                fields ? resolveField(node.field, fields) : node.field,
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
