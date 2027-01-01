import type { WorkspaceSettings } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { applyProfile, PROFILES } from "./profiles.ts"

const settings: WorkspaceSettings = {
  ignore: ["build"],
  noteNameCollisions: "block",
  linkTarget: "shortest",
  doubleBracket: true,
  snippets: ["wide.css"],
  enabledPlugins: ["image", "code"],
}

function profile(id: string) {
  const found = PROFILES.find((candidate) => candidate.id === id)
  if (!found) throw new Error(`no profile ${id}`)
  return found
}

describe("profiles", () => {
  it("offers writing and developing with agents", () => {
    expect(PROFILES.map((candidate) => candidate.name)).toEqual([
      "Writing",
      "Developing with agents",
    ])
  })

  it("writing keeps Typst as the default note type and Markdown off", () => {
    const applied = applyProfile(settings, profile("writing"))
    expect(applied.defaultNoteType).toBe("typst")
    expect(applied.enabledPlugins).toEqual([
      "image",
      "code",
      "pdf",
      "templates",
    ])
  })

  it("developing with agents turns Markdown notes and terminals on and makes them the default", () => {
    const applied = applyProfile(settings, profile("agents"))
    expect(applied.defaultNoteType).toBe("markdown")
    expect(applied.enabledPlugins).toEqual([
      "image",
      "code",
      "pdf",
      "templates",
      "markdown",
      "terminal",
    ])
  })

  it("only writes the default note type and the enabled plugins", () => {
    const applied = applyProfile(settings, profile("agents"))
    expect(applied).toEqual({
      ...settings,
      defaultNoteType: "markdown",
      enabledPlugins: [
        "image",
        "code",
        "pdf",
        "templates",
        "markdown",
        "terminal",
      ],
    })
  })

  it("leaves no trace of the profile in the settings", () => {
    for (const candidate of PROFILES) {
      expect(JSON.stringify(applyProfile(settings, candidate))).not.toContain(
        candidate.id,
      )
    }
  })
})
