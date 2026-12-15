// A sandboxed-ui plugin: a page in a frame on its own origin. `window.rocky`
// is the message API Rocky injects; every call is checked against the
// permissions in rocky-plugin.json.
const result = document.getElementById("result")
const probeResult = document.getElementById("probe-result")

rocky.on("init", ({ theme }) => {
  document.documentElement.dataset.theme = theme
})
rocky.on("theme", ({ theme }) => {
  document.documentElement.dataset.theme = theme
})

const read = () => {
  const path = document.getElementById("path").value
  rocky.vault.read(path).then(
    (text) => {
      result.textContent = text
    },
    (error) => {
      result.textContent = `${error.code}: ${error.message}`
    },
  )
}
document.getElementById("read").addEventListener("click", read)
document.getElementById("path").addEventListener("keydown", (event) => {
  if (event.key === "Enter") read()
})

const attempt = async (work) => {
  try {
    return (await work()) ?? "reached"
  } catch (error) {
    return `blocked (${error.name})`
  }
}

// Tauri puts its IPC bridge on the page under this name.
const TAURI_IPC = "__TAURI_INTERNALS__"

// What a plugin can reach from inside its frame: nothing of Rocky's page.
document.getElementById("probe").addEventListener("click", async () => {
  const outcome = {
    "parent document": await attempt(() => parent.document.title),
    "write to the parent page": await attempt(() => {
      parent.document.body.setAttribute("data-pwned", "yes")
    }),
    "Tauri IPC of the top window": await attempt(
      () => top[TAURI_IPC] && "reached",
    ),
    "Tauri IPC of this frame": typeof window[TAURI_IPC],
    "local storage": await attempt(() => localStorage.getItem("rocky")),
    cookies: await attempt(() => document.cookie),
    "fetch another site": await attempt(() =>
      fetch("https://example.com/", { mode: "no-cors" }),
    ),
  }
  probeResult.textContent = JSON.stringify(outcome, null, 2)
})
