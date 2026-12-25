import { Ast, TermNode } from './types.js';
import { ParseError } from './errors.js';
import { isTooLong } from './pattern.js';
import { Token, tokenize } from './tokenize.js';

/**
 * How deep the tree may go. Each word joined by AND or OR adds a level, as does
 * each group, tag and NOT. Everything that walks the tree is recursive, and
 * without a limit a hostile query overflows the stack with a RangeError instead
 * of being reported as a bad query.
 */
const MAX_DEPTH = 500;

/**
 * How many parts a tag such as `hours.worked` may have. MongoDB nests documents
 * no deeper, and looking up each part takes a walk through the row.
 */
const MAX_TAG_PARTS = 100;

/**
 * Recursive descent with the usual precedence: NOT binds tighter than AND,
 * which binds tighter than OR. Adjacent operands are an implicit AND, so
 * `a b` and `a AND b` are the same query.
 *
 * The precedence levels are what make `(a AND b) OR c` work. An earlier
 * implementation built the tree by chaining to the right from a single level,
 * which let a group's closing parenthesis be swallowed by the recursion.
 */
class Parser {
    readonly #depths = new Map<Ast, number>();
    #groups = 0;
    #index = 0;
    readonly #lastBareTerm: number;
    readonly #query: string;
    readonly #tokens: Token[];

    constructor(query: string, tokens: Token[]) {
        this.#query = query;
        this.#tokens = tokens;
        this.#lastBareTerm = lastBareTermPosition(tokens);
    }

    parse(): Ast | null {
        if (this.#tokens.length === 0) {
            return null;
        }

        const result = this.#expression();
        const extra = this.#peek();

        if (extra) {
            throw new ParseError(
                extra.kind === 'close'
                    ? 'Unmatched closing parenthesis'
                    : 'Unexpected token',
                this.#query,
                extra.position,
            );
        }

        return result;
    }

    #peek(): Token | undefined {
        return this.#tokens[this.#index];
    }

    #next(): Token | undefined {
        const token = this.#tokens[this.#index];

        if (token) {
            this.#index += 1;
        }

        return token;
    }

    /** Records how deep a new branch of the tree is. Terms count as zero. */
    #node(node: Exclude<Ast, TermNode>, token: Token): Ast {
        const children =
            'operand' in node ? [node.operand] : [node.left, node.right];
        const depth =
            1 + Math.max(...children.map((child) => this.#depths.get(child) ?? 0));

        this.#checkDepth(depth, token);
        this.#depths.set(node, depth);

        return node;
    }

    #checkDepth(depth: number, token: Token): void {
        if (depth > MAX_DEPTH) {
            throw new ParseError(
                'Query is too long or too deeply nested',
                this.#query,
                token.position,
            );
        }
    }

    #checkLength(term: string, token: Token): void {
        if (isTooLong(term)) {
            throw new ParseError(
                'Search term is too long',
                this.#query,
                token.position,
            );
        }
    }

    #endPosition(): number {
        return this.#query.length;
    }

    #expression(): Ast {
        let left = this.#andExpression();

        for (;;) {
            const token = this.#peek();

            if (!token || token.kind !== 'or') {
                return left;
            }

            this.#next();
            left = this.#node(
                { type: 'or', left, right: this.#andExpression() },
                token,
            );
        }
    }

    #andExpression(): Ast {
        let left = this.#unary();

        for (;;) {
            const token = this.#peek();

            if (!token) {
                return left;
            }

            if (token.kind === 'and') {
                this.#next();
                left = this.#node(
                    { type: 'and', left, right: this.#unary() },
                    token,
                );
                continue;
            }

            // Anything that can begin an operand continues the implicit AND.
            if (
                token.kind === 'term' ||
                token.kind === 'tag' ||
                token.kind === 'not' ||
                token.kind === 'open'
            ) {
                left = this.#node(
                    { type: 'and', left, right: this.#unary() },
                    token,
                );
                continue;
            }

            return left;
        }
    }

    #unary(): Ast {
        // A loop rather than recursion, so a long run of NOT cannot overflow
        // the stack before the depth is checked.
        const nots: Token[] = [];

        for (;;) {
            const token = this.#peek();

            if (!token || token.kind !== 'not') {
                break;
            }

            this.#next();
            nots.push(token);
        }

        let result = this.#tagged();

        for (const token of nots.reverse()) {
            result = this.#node({ type: 'not', operand: result }, token);
        }

        return result;
    }

    #tagged(): Ast {
        const token = this.#peek();

        if (token && token.kind === 'tag') {
            this.#next();

            if (token.name.split('.').length > MAX_TAG_PARTS) {
                throw new ParseError(
                    'Tag name has too many parts',
                    this.#query,
                    token.position,
                );
            }

            return this.#node(
                {
                    type: 'scope',
                    field: token.name,
                    operand: this.#primary(),
                },
                token,
            );
        }

        return this.#primary();
    }

    #primary(): Ast {
        const token = this.#next();

        if (!token) {
            throw new ParseError(
                'Expected a search term',
                this.#query,
                this.#endPosition(),
            );
        }

        if (token.kind === 'term') {
            if (token.quoted) {
                this.#checkLength(token.value, token);


                return {
                    type: 'term',
                    value: token.value,
                    quoted: true,
                    openStart: false,
                    openEnd: false,
                };
            }

            let value = token.value;
            let openStart = false;
            // Only the word the user is still typing grows a wildcard.
            let openEnd = token.position === this.#lastBareTerm;

            if (value.startsWith('*')) {
                value = value.slice(1);
                openStart = true;
            }

            if (value.endsWith('*')) {
                value = value.slice(0, -1);
                openEnd = true;
            }

            // Without the outer wildcards, so that what toString adds to the
            // last word cannot take it over the limit.
            this.#checkLength(value, token);

            return { type: 'term', value, quoted: false, openStart, openEnd };
        }

        if (token.kind === 'open') {
            this.#groups += 1;
            this.#checkDepth(this.#groups, token);
            const inner = this.#expression();
            const closing = this.#peek();

            if (!closing || closing.kind !== 'close') {
                throw new ParseError(
                    'Unclosed parenthesis',
                    this.#query,
                    token.position,
                );
            }

            this.#next();
            this.#groups -= 1;

            return inner;
        }

        throw new ParseError(
            'Expected a search term',
            this.#query,
            token.position,
        );
    }
}

/**
 * Where the query's final word starts, or -1 when that word is quoted or the
 * query has no words at all.
 *
 * It has to be the last term outright rather than the last *unquoted* one. In
 * `a "b"` the word the user is still typing is the quoted one, which asked for
 * an exact match; reaching past it to loosen `a` would change the meaning of a
 * word they had already finished. Trailing parentheses are skipped, so the
 * last word in `(a b)` still counts.
 */
function lastBareTermPosition(tokens: Token[]): number {
    for (let index = tokens.length - 1; index >= 0; index -= 1) {
        const token = tokens[index];

        if (token && token.kind === 'term') {
            return token.quoted ? -1 : token.position;
        }
    }

    return -1;
}

/**
 * Parse a query string. Returns `null` for an empty or whitespace-only query,
 * which both compilers treat as "match everything" so a blank search box does
 * not need special handling at every call site.
 */
export function parse(query: string): Ast | null {
    return new Parser(query, tokenize(query)).parse();
}
