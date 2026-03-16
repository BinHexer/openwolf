import { describe, it, expect } from "vitest";
import { runSetup } from "./setup.js";

describe("setup", () => {
  it("exports runSetup as a function", () => {
    expect(typeof runSetup).toBe("function");
  });
});
