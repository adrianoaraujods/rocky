/**
 * The new `.xlsx` file in the plugin's manifest (`create.text`): a workbook with
 * one empty sheet. A test makes it again from here and compares.
 *
 * A new file is made from text, so that it is never on disk half made. An
 * `.xlsx` file is a zip archive, whose bytes are text as long as none is over
 * 127. That leaves the parts uncompressed, and gives each spaces at its end
 * until its checksum has only such bytes.
 */
import { crc32 } from "node:zlib"

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const OFFICE = "http://schemas.openxmlformats.org"
const RELATIONS = `${OFFICE}/officeDocument/2006/relationships`
const MAIN = `${OFFICE}/spreadsheetml/2006/main`
const TYPES = "application/vnd.openxmlformats"

const PARTS: Record<string, string> = {
  "[Content_Types].xml": `${XML}<Types xmlns="${OFFICE}/package/2006/content-types"><Default Extension="rels" ContentType="${TYPES}-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPES}-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TYPES}-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
  "_rels/.rels": `${XML}<Relationships xmlns="${OFFICE}/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  "xl/workbook.xml": `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${OFFICE}/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${MAIN}"><sheetData/></worksheet>`,
}

/** The first day a zip archive can name, 1980-01-01. */
const DATE = 0x21

/** A number in `size` bytes, the lowest first. */
function bytes(value: number, size: number): string {
  return Array.from({ length: size }, (_, index) =>
    String.fromCharCode((value >>> (8 * index)) & 0xff),
  ).join("")
}

function isText(data: string): boolean {
  return Buffer.from(data, "latin1").every((byte) => byte < 0x80)
}

export function newWorkbookText(): string {
  let files = ""
  let list = ""
  for (const [name, part] of Object.entries(PARTS)) {
    let content = part
    const about = () => {
      const size = bytes(content.length, 4)
      // Version 2.0, no flags, not compressed, midnight.
      return `${bytes(20, 2)}${bytes(0, 6)}${bytes(DATE, 2)}${bytes(crc32(content), 4)}${size}${size}${bytes(name.length, 2)}${bytes(0, 2)}`
    }
    // The next part starts after this one, and that is a number too.
    const header = () => `PK\x03\x04${about()}${name}`
    const end = () => files.length + header().length + content.length
    while (!isText(about()) || !isText(bytes(end(), 4))) content += " "
    list += `PK\x01\x02${bytes(20, 2)}${about()}${bytes(0, 10)}${bytes(files.length, 4)}${name}`
    files += `${header()}${content}`
  }
  const count = bytes(Object.keys(PARTS).length, 2)
  // Nothing here can make it longer; its size is text as it is.
  if (!isText(bytes(list.length, 4))) throw new Error("not text: the file list")
  return `${files}${list}PK\x05\x06${bytes(0, 4)}${count}${count}${bytes(list.length, 4)}${bytes(files.length, 4)}${bytes(0, 2)}`
}
