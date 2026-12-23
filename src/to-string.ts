import { Ast } from './types.js';

/**
 * Render a parsed query back to text.
 *
 * The output is the *standardized* form, not the input: grouping is explicit,
 * the implicit AND is spelled out, and a term that matches a prefix carries
 * the `*` that says so. That makes the two things a reader most often wants to
 * check visible at a glance — how the query grouped, and which word grew the
 * trailing wildcard.
 *
 *     parse('carbonate vitamin')   ->  (carbonate AND vitamin*)
 *     parse('a OR b AND c')        ->  (a OR (b AND c*))
 *     parse('NOT (x y)')           ->  (NOT (x AND y*))
 *     parse('name:(NOT "Tyler")')  ->  name:(NOT "Tyler")
 *
 * The result re-parses to an equivalent tree, so it round-trips.
 */
export function toString(ast: Ast | null): string {
    if (ast === null) {
        return '';
    }

    return render(ast);
}

function quote(value: string): string {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function render(node: Ast): string {
    switch (node.type) {
        case 'term': {
            if (node.quoted) {
                return quote(node.value);
            }

            return `${node.openStart ? '*' : ''}${node.value}${node.openEnd ? '*' : ''}`;
        }

        case 'scope':
            // `a:b:c` does not parse, so a tag inside a tag keeps its group.
            return node.operand.type === 'scope'
                ? `${node.field}:(${render(node.operand)})`
                : `${node.field}:${render(node.operand)}`;

        case 'not':
            return `(NOT ${render(node.operand)})`;

        case 'and':
            return `(${render(node.left)} AND ${render(node.right)})`;

        case 'or':
            return `(${render(node.left)} OR ${render(node.right)})`;
    }
}
