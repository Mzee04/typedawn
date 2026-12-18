import { describe, expect, it } from "vitest";
import {
  getArray,
  getBoolean,
  getInteger,
  getNonEmptyString,
  getNullableInteger,
  getNumber,
  getObject,
  getOneOf,
  getString,
  getStringArray,
  isObject,
  mapObjects,
} from "../src/validate.ts";

describe("validate", () => {
  it("recognises objects", () => {
    expect(isObject({})).toBe(true);
    expect(isObject([])).toBe(false);
    expect(isObject(null)).toBe(false);
  });

  it("reads good values", () => {
    const src = { o: {}, s: "x", b: true, n: 1.5, i: 2, z: null, a: [1], sa: ["a"] };
    expect(getObject(src, "o")).toEqual({});
    expect(getString(src, "s")).toBe("x");
    expect(getNonEmptyString(src, "s")).toBe("x");
    expect(getBoolean(src, "b")).toBe(true);
    expect(getNumber(src, "n")).toBe(1.5);
    expect(getInteger(src, "i")).toBe(2);
    expect(getNullableInteger(src, "z")).toBeNull();
    expect(getNullableInteger(src, "i")).toBe(2);
    expect(getArray(src, "a")).toEqual([1]);
    expect(getStringArray(src, "sa")).toEqual(["a"]);
    expect(getOneOf(src, "s", ["x", "y"])).toBe("x");
  });

  it.each([
    ["object", () => getObject({}, "k", "w"), 'Invalid "w.k": must be an object'],
    ["string", () => getString({ k: 1 }, "k"), 'Invalid "k": must be a string'],
    ["non-empty", () => getNonEmptyString({ k: "" }, "k"), "non-empty"],
    ["boolean", () => getBoolean({ k: 1 }, "k"), "a boolean"],
    ["number", () => getNumber({ k: -1 }, "k"), "a number >= 0"],
    ["nan", () => getNumber({ k: Number.NaN }, "k"), "a number"],
    ["integer", () => getInteger({ k: 1.5 }, "k"), "an integer >= 0"],
    ["min", () => getInteger({ k: 0 }, "k", "", 1), "a number >= 1"],
    ["nullable", () => getNullableInteger({ k: "a" }, "k"), "a number"],
    ["array", () => getArray({ k: 1 }, "k"), "an array"],
    ["string array", () => getStringArray({ k: ["a", 1] }, "k"), "an array of strings"],
    ["one of", () => getOneOf({ k: "z" }, "k", ["x", "y"]), "one of x, y"],
  ])("rejects bad %s", (_label, run, message) => {
    expect(run).toThrow(message);
  });

  it("maps objects with a position in errors", () => {
    expect(mapObjects({ l: [{ a: 1 }] }, "l", "", (item) => item["a"])).toEqual([1]);
    expect(() => mapObjects({ l: [{}, 3] }, "l", "w", () => 0)).toThrow('Invalid "w.l[1]"');
  });
});
