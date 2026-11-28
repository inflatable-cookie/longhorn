import { expect, test } from "bun:test";
import { definedTasks } from "./verify-documented-commands.ts";

test("reads only task keys in all TOML task forms", () => {
  expect(
    [
      ...definedTasks(`
[tasks]
"one" = "echo one"
two = ["one"]
[tasks."three:sub"]
run = "echo three"
[other]
phantom = ["one"]
`),
    ].sort(),
  ).toEqual(["one", "three:sub", "two"]);
  expect(() => definedTasks("[other]\nx = 1")).toThrow();
});
