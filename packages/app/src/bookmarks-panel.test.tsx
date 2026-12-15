import type { Client, TreeNode, VaultRef } from "@rocky/client"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { BookmarksPanel } from "./bookmarks-panel.tsx"

const file = (path: string): TreeNode => ({
  name: path,
  path,
  kind: "file",
  children: [],
})
const root = (children: TreeNode[]): TreeNode => ({
  name: "",
  path: "",
  kind: "folder",
  children,
})

describe("BookmarksPanel", () => {
  it("lists nested shortcuts, follows changes, and opens the selected path", async () => {
    let tree = root([
      file("one.url"),
      {
        ...root([file("folder/two.URL"), file("folder/no.txt")]),
        kind: "folder",
        path: "folder",
      },
    ])
    let changed: () => void = vi.fn<() => void>()
    const stop = vi.fn<() => void>()
    const client = {
      tree: async () => tree,
      watchVault: (callback: () => void) => {
        changed = callback
        return stop
      },
    } as unknown as Client
    const onOpen = vi.fn<(path: string) => void>()
    const view = render(
      <BookmarksPanel
        client={client}
        vault={{ kind: "desktop", path: "/vault" } as unknown as VaultRef}
        onOpen={onOpen}
      />,
    )
    fireEvent.click(
      await screen.findByRole("button", { name: "folder/two.URL" }),
    )
    expect(onOpen).toHaveBeenCalledWith("folder/two.URL")
    expect(screen.queryByText("folder/no.txt")).toBeNull()
    tree = root([file("new.url")])
    act(() => changed())
    await waitFor(() => expect(screen.queryByText("one.url")).toBeNull())
    expect(await screen.findByText("new.url")).toBeTruthy()
    view.unmount()
    expect(stop).toHaveBeenCalled()
  })
})
