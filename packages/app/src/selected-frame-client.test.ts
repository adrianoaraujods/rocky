import { expect, it, vi } from "vitest"
import { selectedFrameClient } from "./selected-frame-client.ts"

it("limits a selected frame to its handle for reads and writes", async () => {
  const read = vi.fn(async () => new Uint8Array([1]))
  const write = vi.fn(async () => {})
  const client = selectedFrameClient(
    { readPluginFile: vi.fn() },
    { read, write, pick: vi.fn(), open: vi.fn() },
    "handle",
  )
  expect(await client.readFile("handle")).toEqual(new Uint8Array([1]))
  await client.writeFile("handle", "hello")
  expect(write).toHaveBeenCalledWith(
    "handle",
    new TextEncoder().encode("hello"),
  )
  await client.writeFileBytes("handle", new Uint8Array([2]))
  expect(write).toHaveBeenCalledWith("handle", new Uint8Array([2]))
  await expect(client.readFile("../other")).rejects.toThrow()
  await expect(client.writeFile("other", "x")).rejects.toThrow()
  await expect(
    client.writeFileBytes("other", new Uint8Array()),
  ).rejects.toThrow()
  expect(read).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledTimes(2)
})
