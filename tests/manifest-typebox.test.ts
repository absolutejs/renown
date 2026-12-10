import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { manifest } from "../src/manifest.ts";

describe("manifest schemas are typebox 1.x schemas", () => {
  test("settings is a typebox 1.x object schema", () => {
    expect(Type.IsObject(manifest.settings)).toBe(true);
    expect(Value.Default(manifest.settings, {})).toEqual({});
  });

  test("every tool input is a typebox 1.x object or union schema", () => {
    const tools = Object.entries(manifest.tools ?? {});
    expect(tools.length).toBeGreaterThan(0);
    for (const [name, tool] of tools) {
      const recognised = Type.IsObject(tool.input) || Type.IsUnion(tool.input);
      expect({ name, recognised }).toEqual({ name, recognised: true });
    }
  });
});
