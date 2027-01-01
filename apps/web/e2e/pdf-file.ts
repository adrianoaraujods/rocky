/** What a page of a made-up PDF has; US Letter, not rotated, by default. */
type Page = string | { text: string; box?: [number, number]; rotate?: number }

/** An entry of a made-up PDF's outline: `to` is what a destination holds after
 * its page, `/Fit` by default. */
export type OutlineItem = {
  title: string
  /** 1-based; none leads nowhere. */
  page?: number
  to?: string
  url?: string
  items?: OutlineItem[]
}

/**
 * A valid PDF with one line of Helvetica text per page, an inch from the left
 * and 92 points from the top of the page as it is before it is rotated.
 */
export function pdfWithPages(
  lines: Page[],
  outline: OutlineItem[] = [],
): string {
  const objects: string[] = []
  const pageIds = lines.map((_, index) => 4 + index * 2)
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>"
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${lines.length} >>`
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  lines.forEach((line, index) => {
    const page = typeof line === "string" ? { text: line } : line
    const [width, height] = page.box ?? [612, 792]
    const content = `BT /F1 24 Tf 72 ${height - 92} Td (${page.text}) Tj ET`
    objects[4 + index * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${page.rotate ?? 0} /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`
    objects[5 + index * 2] =
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
  })
  /** Writes `items` as the children of `parent`; gives the first and last. */
  const addItems = (items: OutlineItem[], parent: number): string => {
    const ids = items.map(() => objects.push("") - 1)
    items.forEach(({ title, page, to = "/Fit", url, items: inside }, index) => {
      const id = ids[index]
      const links = [
        index > 0 ? `/Prev ${ids[index - 1]} 0 R` : "",
        index < ids.length - 1 ? `/Next ${ids[index + 1]} 0 R` : "",
        page ? `/Dest [${pageIds[page - 1]} 0 R ${to}]` : "",
        url ? `/A << /S /URI /URI (${url}) >>` : "",
        inside ? addItems(inside, id) : "",
      ]
      objects[id] =
        `<< /Title (${title}) /Parent ${parent} 0 R ${links.join(" ")} >>`
    })
    return `/First ${ids[0]} 0 R /Last ${ids.at(-1)} 0 R /Count ${ids.length}`
  }
  if (outline.length > 0) {
    const root = objects.push("") - 1
    objects[root] = `<< /Type /Outlines ${addItems(outline, root)} >>`
    objects[1] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${root} 0 R >>`
  }
  let out = "%PDF-1.4\n"
  const offsets: number[] = []
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`
  for (let id = 1; id < objects.length; id++) {
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}
