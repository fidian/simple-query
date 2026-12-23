import { FieldSpec } from './types.js';
import { UnknownFieldError } from './errors.js';

function knownFields(fields: FieldSpec): string[] {
    return [
        ...new Set([
            ...fields.searchable,
            ...Object.keys(fields.taggable ?? {}),
        ]),
    ];
}

/**
 * The path a tag refers to. Only the spec's own properties count: the tag name
 * comes from the query, and `constructor:x` must not find the one every object
 * inherits.
 */
export function resolveField(field: string, fields: FieldSpec): string {
    if (fields.taggable && Object.hasOwn(fields.taggable, field)) {
        const mapped = fields.taggable[field];

        if (mapped !== undefined) {
            return mapped;
        }
    }

    if (fields.searchable.includes(field)) {
        return field;
    }

    throw new UnknownFieldError(field, knownFields(fields));
}
