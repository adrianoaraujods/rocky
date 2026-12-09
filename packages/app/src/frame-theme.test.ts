import { describe, expect, it } from "vitest";

import { cssColorToHex } from "./frame-theme.ts";

// Expected values are Tailwind's published hex equivalents of its oklch
// palette, an independent source for the conversion.
describe("app colour tokens as engine colours", () => {
  it.each([
    ["oklch(1 0 0)", "#ffffff"],
    ["oklch(0.985 0 0)", "#fafafa"],
    ["oklch(0.922 0 0)", "#e5e5e5"],
    ["oklch(0.145 0 0)", "#0a0a0a"],
    ["oklch(0.577 0.245 27.325)", "#e7000b"],
    ["oklch(57.7% 0.245 27.325)", "#e7000b"],
    ["oklab(0.577 0.2177 0.1125)", "#e7000b"],
    ["rgb(231, 0, 11)", "#e7000b"],
    ["#E7000B", "#e7000b"],
    ["color(srgb 1 0.5 0)", "#ff8000"],
  ])("reads %s as %s", (color, hex) => {
    expect(cssColorToHex(color, "#000000")).toBe(hex);
  });

  it("lays a translucent colour over the background", () => {
    expect(cssColorToHex("rgb(255 255 255 / 0.2)", "#000000")).toBe("#333333");
    expect(cssColorToHex("oklch(1 0 0 / 20%)", "#000000")).toBe("#333333");
    expect(cssColorToHex("rgba(0, 0, 0, 0)", "#fafafa")).toBe("#fafafa");
  });

  it("gives nothing for a colour it cannot read", () => {
    expect(cssColorToHex("", "#000000")).toBeUndefined();
    expect(cssColorToHex("var(--background)", "#000000")).toBeUndefined();
  });
});
