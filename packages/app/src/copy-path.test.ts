import type { VaultRef } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { systemPaths } from "./copy-path.ts"

const inFolder = (folder: string, path: string) =>
  systemPaths({ kind: "folder", path: folder }, "desktop")?.(path)

describe("The path from the system root", () => {
  it("has the system's own separators", () => {
    expect(inFolder("/home/me/Vault", "Work/Ideas.typ")).toBe(
      "/home/me/Vault/Work/Ideas.typ",
    )
    expect(inFolder("C:\\Users\\me\\Vault", "Work/Ideas.typ")).toBe(
      "C:\\Users\\me\\Vault\\Work\\Ideas.typ",
    )
    // On Linux and macOS a backslash is a letter like any other.
    expect(inFolder("/home/me/a\\b", "Work/c\\d.typ")).toBe(
      "/home/me/a\\b/Work/c\\d.typ",
    )
  })

  it("is the one Windows shows, not the long form the vault is opened by", () => {
    expect(inFolder("\\\\?\\C:\\Vault", "Ideas.typ")).toBe(
      "C:\\Vault\\Ideas.typ",
    )
    expect(inFolder("\\\\?\\UNC\\nas\\me\\Vault", "Work/Ideas.typ")).toBe(
      "\\\\nas\\me\\Vault\\Work\\Ideas.typ",
    )
  })

  it("has one separator after a drive or the root", () => {
    expect(inFolder("/", "Ideas.typ")).toBe("/Ideas.typ")
    expect(inFolder("\\\\?\\D:\\", "Ideas.typ")).toBe("D:\\Ideas.typ")
  })

  it.each<[string, VaultRef | undefined, "desktop" | "web" | "android"]>([
    ["without a vault", undefined, "desktop"],
    ["in a browser vault", { kind: "browser", name: "My vault" }, "web"],
    [
      "in a folder of the browser",
      { kind: "picked", id: "1", name: "V" },
      "web",
    ],
    ["on a server", { kind: "server", name: "V" }, "web"],
    ["on Android", { kind: "folder", path: "/storage/V" }, "android"],
  ])("is not known %s", (_, vault, platform) => {
    expect(systemPaths(vault, platform)).toBeUndefined()
  })
})
