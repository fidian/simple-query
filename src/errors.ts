/**
 * Thrown when a query string cannot be parsed. The position is a zero-based
 * index into the original query, so a UI can point at the offending character.
 */
export class ParseError extends Error {
    readonly position: number;
    readonly query: string;

    constructor(message: string, query: string, position: number) {
        super(`${message} at character ${position}`);
        this.name = 'ParseError';
        this.position = position;
        this.query = query;
    }
}

/**
 * Thrown when a tag names a field the caller did not declare. Surfacing this
 * rather than quietly matching nothing is deliberate: a typo in a field name
 * looks exactly like "no results" otherwise.
 */
export class UnknownFieldError extends Error {
    readonly field: string;
    readonly known: string[];

    constructor(field: string, known: string[]) {
        super(
            `Unknown field "${field}". Known fields: ${known.length ? known.join(', ') : '(none)'}`,
        );
        this.name = 'UnknownFieldError';
        this.field = field;
        this.known = known;
    }
}
