import { AndNode, Ast, FieldSpec, MongoFilter, OrNode } from './types.js';
import { backtrackingPatternFor } from './pattern.js';
import { resolveField } from './fields.js';

/**
 * Matches no document, using the _id index to do it. Returned when a bare term
 * is searched against a table that declares no searchable fields, which is a
 * legitimate configuration rather than an error.
 */
const MATCHES_NOTHING: MongoFilter = { _id: { $in: [] } };

/**
 * `$regex` as a string with separate `$options` rather than a BSON regular
 * expression, so the filter stays JSON-serializable and readable in a log.
 */
function match(path: string, pattern: string): MongoFilter {
    return { [path]: { $regex: pattern, $options: 'i' } };
}

/**
 * The operands of `a AND b AND c` as one list. MongoDB rejects filters nested
 * more than 100 deep, which a pasted paragraph would reach with one level per
 * word.
 */
function chain(node: AndNode | OrNode): Ast[] {
    const operands: Ast[] = [];
    let current: Ast = node;

    while (current.type === node.type) {
        operands.unshift((current as AndNode | OrNode).right);
        current = (current as AndNode | OrNode).left;
    }

    operands.unshift(current);

    return operands;
}

function compile(
    node: Ast,
    scope: string | null,
    fields: FieldSpec,
): MongoFilter {
    switch (node.type) {
        case 'term': {
            const pattern = backtrackingPatternFor(node);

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
        case 'or':
            return {
                [`$${node.type}`]: chain(node).map((operand) =>
                    compile(operand, scope, fields),
                ),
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
