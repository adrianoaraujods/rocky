const DROP_TAGS = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "option",
  "style",
  "portal",
]);

const SAFE_URL = /^(https?:|mailto:|tel:|data:image\/|blob:|#|typbase:)/i;
const UNSAFE_STYLE = /url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding/i;

/** Bundled families keep the spelling their @font-face rules declare. */
const BUNDLED_FAMILIES = new Map([
  ["iosevka concrete text", "Iosevka Concrete Text"],
  ["iosevka concrete code", "Iosevka Concrete Code"],
  ["concrete math", "Concrete Math"],
]);

function fontFamilyCase(name: string): string {
  const lower = name.toLowerCase();
  const bundled = BUNDLED_FAMILIES.get(lower);
  if (bundled) return bundled;

  if (typeof document !== "undefined" && typeof document.fonts !== "undefined") {
    for (const face of document.fonts) {
      if (face.family.toLowerCase() === lower && /[A-Z]/.test(face.family)) {
        return face.family;
      }
    }
  }

  return name;
}

function normalizeFontFamilies(style: string): string {
  return style.replace(/font-family\s*:\s*([^;]+)/gi, (_match, list: string) => {
    const normalized = list
      .replace(/"([^"]+)"/g, (_quoted, name: string) => `"${fontFamilyCase(name)}"`)
      .replace(/'([^']+)'/g, (_quoted, name: string) => `"${fontFamilyCase(name)}"`);

    return `font-family: ${normalized}`;
  });
}

function cleanStyle(value: string): string {
  return UNSAFE_STYLE.test(value) ? "" : normalizeFontFamilies(value);
}

function cleanUrl(value: string): string | null {
  return SAFE_URL.test(value.trim()) ? value : null;
}

function sanitizeElement(element: Element): void {
  for (const child of [...element.children]) sanitizeElement(child);

  for (const attr of [...element.attributes]) {
    const name = attr.name.toLowerCase();
    const value = attr.value;

    if (name.startsWith("on")) {
      element.removeAttribute(attr.name);
      continue;
    }

    if (
      name === "contenteditable" ||
      name === "srcdoc" ||
      name === "srcset" ||
      name === "imagesrcset"
    ) {
      element.removeAttribute(attr.name);
      continue;
    }

    if (name === "style") {
      const cleaned = cleanStyle(value);
      if (cleaned) element.setAttribute(attr.name, cleaned);
      else element.removeAttribute(attr.name);
      continue;
    }

    if (
      name === "href" ||
      name === "src" ||
      name === "xlink:href" ||
      name === "poster" ||
      name === "action" ||
      name === "formaction" ||
      name === "cite" ||
      name === "data"
    ) {
      const cleaned = cleanUrl(value);
      if (cleaned === null) element.removeAttribute(attr.name);
    }
  }
}

export function sanitizeTypstHtml(raw: string): string {
  if (typeof DOMParser === "undefined") return "";

  const doc = new DOMParser().parseFromString(raw, "text/html");

  for (const element of [...doc.body.querySelectorAll("*")]) {
    if (DROP_TAGS.has(element.localName)) {
      element.remove();
      continue;
    }

    sanitizeElement(element);
  }

  return doc.body.innerHTML;
}
