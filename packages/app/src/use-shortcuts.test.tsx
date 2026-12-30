import { cleanup, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it } from "vitest"

import {
  FrameShortcuts,
  Keybindings,
  useFrameShortcuts,
} from "./use-shortcuts.ts"

afterEach(cleanup)

const binding = (runs: string, key: string) => ({
  command: runs,
  runs,
  key,
  pluginId: "core",
  scope: "app" as const,
})

function Contexts({ children }: { children: ReactNode }) {
  return (
    <Keybindings
      value={[binding("close-tab", "Mod+W"), binding("zoom-in", "Mod+=")]}
    >
      <FrameShortcuts value={["Mod+W", "Mod+="]}>{children}</FrameShortcuts>
    </Keybindings>
  )
}

const keysOf = (pluginId: string) =>
  renderHook(() => useFrameShortcuts(pluginId), { wrapper: Contexts }).result
    .current

describe("the keys a plugin's page hands over", () => {
  it("are the zoom's too, but not from a drawing, which has its own", () => {
    expect(keysOf("spreadsheet")).toEqual(["Mod+W", "Mod+="])
    expect(keysOf("excalidraw")).toEqual(["Mod+W"])
  })
})
