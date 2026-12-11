/** An XML element: enough of XML for test reports. */
export interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(Number.parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(Number.parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? whole;
  });
}

/**
 * Parses the XML document in the text: from the `<?xml` declaration when there is one, else from the first element;
 * other output before or after it is ignored. Returns the root element, or undefined when there is none. Tolerant:
 * unclosed elements are closed at the end.
 */
export function parseXml(text: string): XmlElement | undefined {
  const declaration = text.indexOf('<?xml');
  const start = declaration >= 0 ? declaration : text.search(/<[A-Za-z_]/);
  if (start < 0) return undefined;
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  const tag = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  tag.lastIndex = start;
  let last = start;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    const top = stack[stack.length - 1];
    if (top && m.index > last) top.text += decodeEntities(text.slice(last, m.index));
    last = tag.lastIndex;
    if (m[1] !== undefined) {
      if (top) top.text += m[1];
    } else if (m[2] !== undefined) {
      const i = stack.map((e) => e.name).lastIndexOf(m[2]);
      if (i >= 0) stack.length = i;
      if (stack.length === 0 && root) break;
    } else if (m[3] !== undefined) {
      const element: XmlElement = { name: m[3], attributes: attributes(m[4]), children: [], text: '' };
      if (top) top.children.push(element);
      else if (!root) root = element;
      else break;
      if (!m[5]) stack.push(element);
      else if (!top) break;
    }
  }
  return root;
}

function attributes(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decodeEntities(m[2] ?? m[3] ?? '');
  return out;
}

/** All descendants with the name, in document order. */
export function descendants(element: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (const child of element.children) {
    if (child.name === name) out.push(child);
    out.push(...descendants(child, name));
  }
  return out;
}
