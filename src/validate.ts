export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function label(where: string, key: string): string {
  return where === "" ? key : `${where}.${key}`;
}

function fail(where: string, key: string, expected: string): never {
  throw new Error(`Invalid "${label(where, key)}": must be ${expected}`);
}

export function getObject(source: JsonObject, key: string, where = ""): JsonObject {
  const value = source[key];
  return isObject(value) ? value : fail(where, key, "an object");
}

export function getString(source: JsonObject, key: string, where = ""): string {
  const value = source[key];
  return typeof value === "string" ? value : fail(where, key, "a string");
}

export function getNonEmptyString(source: JsonObject, key: string, where = ""): string {
  const value = getString(source, key, where);
  return value === "" ? fail(where, key, "a non-empty string") : value;
}

export function getBoolean(source: JsonObject, key: string, where = ""): boolean {
  const value = source[key];
  return typeof value === "boolean" ? value : fail(where, key, "a boolean");
}

export function getNumber(source: JsonObject, key: string, where = "", min = 0): number {
  const value = source[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
    return fail(where, key, `a number >= ${min}`);
  }
  return value;
}

export function getInteger(source: JsonObject, key: string, where = "", min = 0): number {
  const value = getNumber(source, key, where, min);
  return Number.isInteger(value) ? value : fail(where, key, `an integer >= ${min}`);
}

export function getNullableInteger(
  source: JsonObject,
  key: string,
  where = "",
  min = 0,
): number | null {
  return source[key] === null ? null : getInteger(source, key, where, min);
}

export function getOneOf<T extends string>(
  source: JsonObject,
  key: string,
  allowed: readonly T[],
  where = "",
): T {
  const value = getString(source, key, where);
  const match = allowed.find((candidate) => candidate === value);
  return match ?? fail(where, key, `one of ${allowed.join(", ")}`);
}

export function getArray(source: JsonObject, key: string, where = ""): unknown[] {
  const value = source[key];
  return Array.isArray(value) ? value : fail(where, key, "an array");
}

export function getStringArray(source: JsonObject, key: string, where = ""): string[] {
  const items = getArray(source, key, where);
  const strings = items.filter((item): item is string => typeof item === "string");
  return strings.length === items.length ? strings : fail(where, key, "an array of strings");
}

export function mapObjects<T>(
  source: JsonObject,
  key: string,
  where: string,
  read: (item: JsonObject, itemWhere: string) => T,
): T[] {
  return getArray(source, key, where).map((item, position) => {
    const itemWhere = `${label(where, key)}[${position}]`;
    if (!isObject(item)) {
      throw new Error(`Invalid "${itemWhere}": must be an object`);
    }
    return read(item, itemWhere);
  });
}
