import { describe, expect, it, vi } from "vitest"

import {
  type FrameHost,
  frameCsp,
  handleFrameCall,
  parseFrameRequest,
} from "./frame-api.ts"

function host(permissions: string[], overrides: Partial<FrameHost> = {}) {
  const files = new Map([["Notes/Ideas.typ", "= Ideas"]])
  const written: [string, string][] = []
  const writtenBytes: [string, number[]][] = []
  const copied: string[] = []
  const opened: string[] = []
  const value: FrameHost = {
    permissions,
    readFile: async (path) => {
      const text = files.get(path)
      return text === undefined ? null : new TextEncoder().encode(text)
    },
    writeFile: async (path, text) => {
      written.push([path, text])
    },
    writeFileBytes: async (path, bytes) => {
      writtenBytes.push([path, [...bytes]])
    },
    writeClipboard: async (text) => {
      copied.push(text)
    },
    openExternal: async (url) => {
      opened.push(url)
    },
    pickLink: async () => null,
    linkStates: async (links) => links.map(() => "missing"),
    embedText: async (place) => `![[Costs.xlsx#${place}]]`,
    ...overrides,
  }
  return { host: value, written, writtenBytes, copied, opened }
}

describe("the frame's message API (ADR-0029)", () => {
  it("reads a vault file only when the manifest declares vault:read", async () => {
    const allowed = host(["vault:read"])
    expect(
      await handleFrameCall(
        "vault.read",
        { path: "Notes/Ideas.typ" },
        allowed.host,
      ),
    ).toBe("= Ideas")

    const denied = host(["vault:write", "clipboard"])
    await expect(
      handleFrameCall("vault.read", { path: "Notes/Ideas.typ" }, denied.host),
    ).rejects.toMatchObject({
      code: "permission-denied",
      message: expect.stringContaining("vault:read"),
    })
  })

  it("reads a vault file's bytes with vault:read too", async () => {
    const { host: value } = host(["vault:read"])
    const bytes = await handleFrameCall(
      "vault.readBytes",
      { path: "Notes/Ideas.typ" },
      value,
    )
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe("= Ideas")
    await expect(
      handleFrameCall("vault.readBytes", { path: "Nowhere.bin" }, value),
    ).rejects.toMatchObject({ code: "not-found" })
  })

  it("writes a vault file only when the manifest declares vault:write", async () => {
    const allowed = host(["vault:write"])
    await handleFrameCall(
      "vault.write",
      { path: "Notes/Ideas.typ", text: "= New" },
      allowed.host,
    )
    expect(allowed.written).toEqual([["Notes/Ideas.typ", "= New"]])

    const denied = host(["vault:read"])
    await expect(
      handleFrameCall(
        "vault.write",
        { path: "Notes/Ideas.typ", text: "= New" },
        denied.host,
      ),
    ).rejects.toMatchObject({ code: "permission-denied" })
    expect(denied.written).toEqual([])
  })

  it("writes a vault file's bytes only with vault:write, and only bytes", async () => {
    const allowed = host(["vault:write"])
    await handleFrameCall(
      "vault.writeBytes",
      { path: "Budget.xlsx", bytes: new Uint8Array([0x50, 0x4b, 0xff]) },
      allowed.host,
    )
    expect(allowed.writtenBytes).toEqual([["Budget.xlsx", [0x50, 0x4b, 0xff]]])

    await expect(
      handleFrameCall(
        "vault.writeBytes",
        { path: "Budget.xlsx", bytes: "PK" },
        allowed.host,
      ),
    ).rejects.toMatchObject({ code: "invalid-params" })

    const denied = host(["vault:read"])
    await expect(
      handleFrameCall(
        "vault.writeBytes",
        { path: "Budget.xlsx", bytes: new Uint8Array([1]) },
        denied.host,
      ),
    ).rejects.toMatchObject({ code: "permission-denied" })
    expect(denied.writtenBytes).toEqual([])
  })

  it("opens the link picker only with link-picker, and answers with nothing but the pick", async () => {
    const picked = {
      target: "Ideas",
      path: "../Notes/Ideas.md",
      heading: "Next",
      name: "Ideas",
    }
    const pickLink = vi.fn<FrameHost["pickLink"]>(async () => ({
      ...picked,
      files: ["Secret.md"],
    }))
    const allowed = host(["link-picker"], { pickLink })
    expect(
      await handleFrameCall("links.pick", { files: true }, allowed.host),
    ).toEqual(picked)

    pickLink.mockClear()
    const denied = host(["vault:read", "vault:write"], { pickLink })
    await expect(
      handleFrameCall("links.pick", undefined, denied.host),
    ).rejects.toMatchObject({
      code: "permission-denied",
      message: expect.stringContaining("link-picker"),
    })
    expect(pickLink).not.toHaveBeenCalled()
  })

  it("takes a web address only for a page that asks for them", async () => {
    const pickLink = vi.fn<FrameHost["pickLink"]>(async () => ({
      address: "https://example.com",
    }))
    const { host: value } = host(["link-picker"], { pickLink })
    expect(
      await handleFrameCall("links.pick", { addresses: true }, value),
    ).toEqual({ address: "https://example.com" })
    await handleFrameCall("links.pick", undefined, value)
    expect(pickLink.mock.calls).toEqual([
      [{ addresses: true }],
      [{ addresses: false }],
    ])
  })

  it("answers null when the picker is cancelled", async () => {
    const { host: value } = host(["link-picker"])
    expect(await handleFrameCall("links.pick", undefined, value)).toBeNull()
  })

  it("tells what became of links only with vault:read", async () => {
    const allowed = host(["vault:read"])
    expect(
      await handleFrameCall("links.states", { links: ["[[A]]"] }, allowed.host),
    ).toEqual(["missing"])
    await expect(
      handleFrameCall("links.states", { links: ["[[A]]", 1] }, allowed.host),
    ).rejects.toMatchObject({ code: "invalid-params" })
    await expect(
      handleFrameCall(
        "links.states",
        { links: ["[[A]]"] },
        host(["link-picker"]).host,
      ),
    ).rejects.toMatchObject({ code: "permission-denied" })
  })

  it("tells what embeds a place in the page's file only with vault:read", async () => {
    const allowed = host(["vault:read"]).host
    expect(
      await handleFrameCall("links.embed", { place: "Budget!A1" }, allowed),
    ).toBe("![[Costs.xlsx#Budget!A1]]")
    await expect(
      handleFrameCall("links.embed", {}, allowed),
    ).rejects.toMatchObject({ code: "invalid-params" })
    await expect(
      handleFrameCall(
        "links.embed",
        { place: "Budget!A1" },
        host(["link-picker", "clipboard"]).host,
      ),
    ).rejects.toMatchObject({ code: "permission-denied" })
  })

  it("copies to the clipboard only with the clipboard permission", async () => {
    const allowed = host(["clipboard"])
    await handleFrameCall("clipboard.writeText", { text: "hi" }, allowed.host)
    expect(allowed.copied).toEqual(["hi"])

    const denied = host(["vault:read"])
    await expect(
      handleFrameCall("clipboard.writeText", { text: "hi" }, denied.host),
    ).rejects.toMatchObject({ code: "permission-denied" })
    expect(denied.copied).toEqual([])
  })

  it("opens web links outside Rocky only with open-external, and only web links", async () => {
    const allowed = host(["open-external"])
    await handleFrameCall(
      "shell.openExternal",
      { url: "https://example.com/docs" },
      allowed.host,
    )
    expect(allowed.opened).toEqual(["https://example.com/docs"])
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "tauri://localhost",
      "not a url",
      "/relative",
    ]) {
      await expect(
        handleFrameCall("shell.openExternal", { url }, allowed.host),
      ).rejects.toMatchObject({ code: "invalid-params" })
    }
    expect(allowed.opened).toHaveLength(1)

    const denied = host([])
    await expect(
      handleFrameCall(
        "shell.openExternal",
        { url: "https://a.com" },
        denied.host,
      ),
    ).rejects.toMatchObject({ code: "permission-denied" })
    expect(denied.opened).toEqual([])
  })

  it("does not touch the vault for a call it refuses", async () => {
    const readFile = vi.fn<FrameHost["readFile"]>(async () => null)
    const { host: value } = host([], { readFile })
    await expect(
      handleFrameCall("vault.read", { path: "Notes/Ideas.typ" }, value),
    ).rejects.toBeDefined()
    expect(readFile).not.toHaveBeenCalled()
  })

  it("answers an unknown method and bad parameters with errors", async () => {
    const { host: value } = host(["vault:read", "vault:write"])
    await expect(
      handleFrameCall("tauri.invoke", { command: "read_note" }, value),
    ).rejects.toMatchObject({ code: "unknown-method" })
    await expect(
      handleFrameCall("vault.read", { path: 4 }, value),
    ).rejects.toMatchObject({ code: "invalid-params" })
    await expect(
      handleFrameCall("vault.read", undefined, value),
    ).rejects.toMatchObject({ code: "invalid-params" })
    await expect(
      handleFrameCall("vault.write", { path: "a.txt" }, value),
    ).rejects.toMatchObject({ code: "invalid-params" })
  })

  it("reports a missing file instead of failing silently", async () => {
    const { host: value } = host(["vault:read"])
    await expect(
      handleFrameCall("vault.read", { path: "Nowhere.txt" }, value),
    ).rejects.toMatchObject({ code: "not-found" })
  })

  it("reads a request only when it is shaped like one", () => {
    expect(
      parseFrameRequest({
        rocky: 1,
        id: 3,
        method: "vault.read",
        params: { path: "a" },
      }),
    ).toEqual({ id: 3, method: "vault.read", params: { path: "a" } })
    for (const data of [
      null,
      "text",
      42,
      { id: 1, method: "vault.read" },
      { rocky: 1, method: "vault.read" },
      { rocky: 1, id: {}, method: "vault.read" },
      { rocky: 1, id: 1, method: 5 },
      { rocky: 2, id: 1, method: "vault.read" },
    ]) {
      expect(parseFrameRequest(data)).toBeUndefined()
    }
  })
})

describe("what a frame may fetch", () => {
  it("allows no network without a network permission", () => {
    const csp = frameCsp(["vault:read", "clipboard"])
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("frame-src 'none'")
    expect(csp).toContain("form-action 'none'")
    expect(csp).toContain("base-uri 'none'")
  })

  it("allows the hosts the manifest names, over https only", () => {
    const csp = frameCsp([
      "vault:read",
      "network:api.example.com,*.cdn.example.com:8443",
      "network:other.org",
    ])
    expect(csp).toContain(
      "connect-src https://api.example.com https://*.cdn.example.com:8443 https://other.org",
    )
    expect(csp).toContain(
      "img-src data: blob: https://api.example.com https://*.cdn.example.com:8443 https://other.org",
    )
  })

  it("lets the page run its own inline script and style, and nothing else", () => {
    const csp = frameCsp([])
    expect(csp).toContain("script-src 'unsafe-inline'")
    expect(csp).toContain("style-src 'unsafe-inline'")
    expect(csp).not.toContain("'unsafe-eval'")
  })
})
