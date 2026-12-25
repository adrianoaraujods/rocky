import type { Client, SelectedFilesHost } from "@rocky/client"
import { expect, it, vi } from "vitest"
import { selectedFrameClient } from "./selected-frame-client.ts"

it("limits a selected frame to its handle for reads and writes", async () => {
  const read = vi.fn<SelectedFilesHost["read"]>(async () => new Uint8Array([1]))
  const write = vi.fn<SelectedFilesHost["write"]>(async () => {})
  const client = selectedFrameClient(
    { readPluginFile: vi.fn<Client["readPluginFile"]>() },
    {
      read,
      write,
      pick: vi.fn<SelectedFilesHost["pick"]>(),
      open: vi.fn<SelectedFilesHost["open"]>(),
    },
    "handle",
    "sheet.xlsx",
  )
  expect(await client.readFile("sheet.xlsx")).toEqual(new Uint8Array([1]))
  await client.writeFile("sheet.xlsx", "hello")
  expect(write).toHaveBeenCalledWith(
    "handle",
    new TextEncoder().encode("hello"),
  )
  await client.writeFileBytes("sheet.xlsx", new Uint8Array([2]))
  expect(write).toHaveBeenCalledWith("handle", new Uint8Array([2]))
  await expect(client.readFile("../other")).rejects.toThrow(
    "File is outside this document",
  )
  await expect(client.writeFile("other", "x")).rejects.toThrow(
    "File is outside this document",
  )
  await expect(
    client.writeFileBytes("other", new Uint8Array()),
  ).rejects.toThrow("File is outside this document")
  // Once to read, and once to see whether the text it replaces has a byte order
  // mark.
  expect(read).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledTimes(2)
})
