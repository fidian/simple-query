/**
 * A single search word.
 *
 * `openEnd` decides whether this matches a word prefix or a whole word, and it
 * is positional: only the last unquoted word in a query gets the implicit
 * trailing wildcard, because that is the word the user is still typing.
 * `FIRST TES` therefore means the whole word FIRST followed by anything
 * starting with TES.
 *
 * An explicit trailing `*` sets it anywhere in the query; quoting clears both
 * flags, since a `*` inside quotes is just another non-word character.
 */
export interface TermNode {
    type: 'term';
    /**
     * The word text alone. Wildcards at either end are stripped into the flags
     * below, so the `*` lives in exactly one place and a rendered tree parses
     * back to the same tree. An interior `*` stays here, where it is a word
     * fragment separator rather than an edge.
     */
    value: string;
    quoted: boolean;
    /** A leading `*`: the match need not start at a word boundary. */
    openStart: boolean;
    /** A trailing `*`, explicit or implied by position. A prefix match. */
    openEnd: boolean;
}

/**
 * Restricts everything beneath it to one field. Produced by `field:value` and
 * by `field:(...)`, which is how a tagged sub-expression is written.
 */
export interface ScopeNode {
    type: 'scope';
    field: string;
    operand: Ast;
}

export interface NotNode {
    type: 'not';
    operand: Ast;
}

export interface AndNode {
    type: 'and';
    left: Ast;
    right: Ast;
}

export interface OrNode {
    type: 'or';
    left: Ast;
    right: Ast;
}

export type Ast = TermNode | ScopeNode | NotNode | AndNode | OrNode;

/**
 * Describes what a query is allowed to look at. `searchable` is what a bare
 * term scans; `taggable` maps a tag name to the path it matches, which lets a
 * caller expose a friendly name for a nested or renamed field.
 */
export interface FieldSpec {
    searchable: readonly string[];
    taggable?: Readonly<Record<string, string>>;
}

/** A MongoDB filter document. Deliberately JSON-serializable. */
export type MongoFilter = Record<string, unknown>;
