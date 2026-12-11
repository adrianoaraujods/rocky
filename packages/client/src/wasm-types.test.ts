import { describe, expectTypeOf, it } from "vitest"

import type { WorkspaceSettings as WasmWorkspaceSettings } from "../wasm/rocky_wasm.d.ts"
import type { WorkspaceSettings } from "./types.ts"

describe("the handwritten WASM DTOs", () => {
  it("keeps workspace settings in line with the client contract", () => {
    expectTypeOf<WasmWorkspaceSettings>().toExtend<WorkspaceSettings>()
    expectTypeOf<WorkspaceSettings>().toExtend<WasmWorkspaceSettings>()
  })
})
