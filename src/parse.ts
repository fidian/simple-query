import { Ast } from './types';
import { ParseError } from './errors';
import { Token, tokenize } from './tokenize';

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
    #index = 0;
    readonly #query: string;
    readonly #tokens: Token[];

    constructor(query: string, tokens: Token[]) {
        this.#query = query;
        this.#tokens = tokens;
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
            left = { type: 'or', left, right: this.#andExpression() };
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
                left = { type: 'and', left, right: this.#unary() };
                continue;
            }

            // Anything that can begin an operand continues the implicit AND.
            if (
                token.kind === 'term' ||
                token.kind === 'tag' ||
                token.kind === 'not' ||
                token.kind === 'open'
            ) {
                left = { type: 'and', left, right: this.#unary() };
                continue;
            }

            return left;
        }
    }

    #unary(): Ast {
        const token = this.#peek();

        if (token && token.kind === 'not') {
            this.#next();

            return { type: 'not', operand: this.#unary() };
        }

        return this.#tagged();
    }

    #tagged(): Ast {
        const token = this.#peek();

        if (token && token.kind === 'tag') {
            this.#next();

            return {
                type: 'scope',
                field: token.name,
                operand: this.#primary(),
            };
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
            return {
                type: 'term',
                value: token.value,
                quoted: token.quoted,
            };
        }

        if (token.kind === 'open') {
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
 * Parse a query string. Returns `null` for an empty or whitespace-only query,
 * which both compilers treat as "match everything" so a blank search box does
 * not need special handling at every call site.
 */
export function parse(query: string): Ast | null {
    return new Parser(query, tokenize(query)).parse();
}
