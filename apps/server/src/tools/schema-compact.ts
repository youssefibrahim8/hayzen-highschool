/**
 * Compact advertised JSON Schema optimizer, adapted from T3 Code's
 * `apps/server/src/mcp/advertisedJsonSchema.ts` (MIT, T3 Tools Inc.).
 *
 * Strips redundant Zod v4 JSON Schema verbosity (`$schema`, `additionalProperties: true`,
 * `MAX_SAFE_INTEGER` bounds, non-string enums rejected by Gemini, redundant nullable `anyOf`
 * wrappers on optional fields) and flattens tagged unions into a single object.
 * Reduces per-turn tool schema token overhead by ~40-55% across OpenAI, Claude, Gemini & Ollama.
 */

type Json = unknown;
type JsonObject = Record<string, Json>;

const isObj = (v: Json): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isNullSchema = (v: Json) => isObj(v) && v.type === "null" && Object.keys(v).length === 1;

const isBareAnyOf = (v: Json): v is { anyOf: Json[] } =>
  isObj(v) && Array.isArray(v.anyOf) && Object.keys(v).length === 1;

const SAFE_INTEGER_BOUNDS: Record<string, number> = {
  maximum: Number.MAX_SAFE_INTEGER,
  minimum: Number.MIN_SAFE_INTEGER,
};

// Gemini rejects function declarations whose enums hold non-string values.
const isNonStringEnum = (key: string, v: Json) =>
  key === "enum" && Array.isArray(v) && v.some((item) => typeof item !== "string");

const tagOf = (branch: JsonObject, key: string): Json => {
  const prop = isObj(branch.properties) ? branch.properties[key] : undefined;
  return isObj(prop) && Array.isArray(prop.enum) && prop.enum.length === 1
    ? prop.enum[0]
    : undefined;
};

/** Flattens a discriminated union of objects into one object with a single tag enum. */
function mergeTaggedObjects(branches: ReadonlyArray<Json>): JsonObject | undefined {
  if (branches.length < 2) return undefined;
  const objects = branches.filter(
    (b): b is JsonObject & { properties: JsonObject } =>
      isObj(b) && b.type === "object" && isObj(b.properties),
  );
  if (objects.length !== branches.length) return undefined;
  const tag = Object.keys(objects[0]!.properties).find((key) => {
    const values = objects.map((obj) => tagOf(obj, key));
    return values.every((v) => v !== undefined) && new Set(values).size === values.length;
  });
  if (!tag) return undefined;

  const properties: JsonObject = {
    [tag]: { type: "string", enum: objects.map((obj) => tagOf(obj, tag)) },
  };
  for (const obj of objects) {
    for (const [name, prop] of Object.entries(obj.properties)) {
      if (name === tag) continue;
      const seen = Object.hasOwn(properties, name) ? properties[name] : undefined;
      if (seen === undefined) properties[name] = prop;
      else if (JSON.stringify(seen) !== JSON.stringify(prop)) {
        const opts = isObj(seen) && isBareAnyOf(seen) ? seen.anyOf : [seen];
        if (!opts.some((o) => JSON.stringify(o) === JSON.stringify(prop))) {
          properties[name] = { anyOf: [...opts, prop] };
        }
      }
    }
  }
  const [first = [], ...others] = objects.map((obj) =>
    Array.isArray(obj.required) ? (obj.required as string[]) : [],
  );
  const requiredByAll = first.filter(
    (name) => name !== tag && others.every((req) => req.includes(name)),
  );
  return { type: "object", properties, required: [tag, ...requiredByAll] };
}

function compact(schema: Json, optional: boolean): Json {
  if (Array.isArray(schema)) return schema.map((item) => compact(item, false));
  if (!isObj(schema)) return schema;
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const result: JsonObject = {};

  for (const [key, value] of Object.entries(schema)) {
    if (key === "$schema") continue;
    if (key === "additionalProperties" && value === true) continue;
    if (
      key === "propertyNames" &&
      isObj(value) &&
      value.type === "string" &&
      Object.keys(value).length === 1
    )
      continue;
    if (Object.hasOwn(SAFE_INTEGER_BOUNDS, key) && SAFE_INTEGER_BOUNDS[key] === value) continue;
    if (isNonStringEnum(key, value)) continue;
    result[key] =
      key === "properties" && isObj(value)
        ? Object.fromEntries(
            Object.entries(value).map(([name, prop]) => [name, compact(prop, !required.has(name))]),
          )
        : compact(value, false);
  }

  // Zod v4 also emits nullable as `type: ["string", "null"]`; on optional fields the null branch is redundant.
  if (optional && Array.isArray(result.type) && result.type.includes("null")) {
    const nonNull = result.type.filter((t) => t !== "null");
    if (nonNull.length === 1) result.type = nonNull[0];
    else if (nonNull.length > 1) result.type = nonNull;
  }

  if (Array.isArray(result.anyOf)) {
    const branches = result.anyOf
      .flatMap((b) => (isBareAnyOf(b) ? b.anyOf : [b]))
      .filter((b) => !(optional && isNullSchema(b)));
    const { anyOf: _anyOf, ...rest } = result;
    const only =
      branches.length === 1
        ? branches[0]
        : (mergeTaggedObjects(branches) ?? (branches.length > 0 ? { anyOf: branches } : undefined));
    if (only && isObj(only)) return { ...rest, ...only };
    return rest;
  }

  return result;
}

export function compactJsonSchema(rawSchema: Record<string, unknown>): Record<string, unknown> {
  const compacted = compact(rawSchema, false);
  return isObj(compacted) ? compacted : rawSchema;
}
