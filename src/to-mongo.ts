import { Ast, FieldSpec, MongoFilter } from './types';
import { patternFor } from './pattern';
import { UnknownFieldError } from './errors';

/**
 * Matches no document, using the _id index to do it. Returned when a bare term
 * is searched against a table that declares no searchable fields, which is a
 * legitimate configuration rather than an error.
 */
const MATCHES_NOTHING: MongoFilter = { _id: { $in: [] } };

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
 * `$regex` as a string with separate `$options` rather than a BSON regular
 * expression, so the filter stays JSON-serializable and readable in a log.
 */
function match(path: string, pattern: string): MongoFilter {
    return { [path]: { $regex: pattern, $options: 'i' } };
}

function compile(
    node: Ast,
    scope: string | null,
    fields: FieldSpec,
): MongoFilter {
    switch (node.type) {
        case 'term': {
            const pattern = patternFor(node);

            if (scope !== null) {
                return match(scope, pattern);
            }

            const searchable = fields.searchable;

            if (searchable.length === 0) {
                return MATCHES_NOTHING;
            }

            if (searchable.length === 1) {
                return match(searchable[0] as string, pattern);
            }

            return {
                $or: searchable.map((field) => match(field, pattern)),
            };
        }

        case 'scope':
            return compile(
                node.operand,
                resolveField(node.field, fields),
                fields,
            );

        case 'not':
            // $nor rather than $not: $not cannot wrap a whole expression, and
            // $nor over one branch also treats a missing field as "does not
            // match", which is how the predicate behaves.
            return { $nor: [compile(node.operand, scope, fields)] };

        case 'and':
            return {
                $and: [
                    compile(node.left, scope, fields),
                    compile(node.right, scope, fields),
                ],
            };

        case 'or':
            return {
                $or: [
                    compile(node.left, scope, fields),
                    compile(node.right, scope, fields),
                ],
            };
    }
}

/**
 * Compile a parsed query into a MongoDB filter. A `null` ast becomes an empty
 * filter, which matches everything.
 *
 * Throws `UnknownFieldError` when a tag names a field the spec does not
 * declare. Callers should surface that as a validation error; silently
 * matching nothing hides typos.
 */
export function toMongo(ast: Ast | null, fields: FieldSpec): MongoFilter {
    if (ast === null) {
        return {};
    }

    return compile(ast, null, fields);
}
