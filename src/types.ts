/**
 * A single search word. `quoted` changes what it matches, not just how it was
 * written: an unquoted term matches a word prefix, a quoted term matches a
 * whole word.
 */
export interface TermNode {
    type: 'term';
    value: string;
    quoted: boolean;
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
