// Stands in for the browser's DOMParser in Node tests: well-formed XML only, with the few parts of the DOM that
// geoimport.js uses. Malformed text gives a <parsererror> document, as a browser does.

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (text) => text.replace(/&(\w+);/g, (_, name) => ENTITIES[name] ?? "");

class XmlElement {
  constructor(name, attributes) {
    Object.assign(this, { nodeType: 1, localName: name.split(":").pop(), attributes, nodes: [], nextSibling: null, nextElementSibling: null });
  }
  get firstChild() { return this.nodes[0] ?? null; }
  get firstElementChild() { return this.nodes.find((node) => node.nodeType === 1) ?? null; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  add(node) {
    if (this.nodes.length) this.nodes.at(-1).nextSibling = node;
    if (node.nodeType === 1) { if (this.lastElement) this.lastElement.nextElementSibling = node; this.lastElement = node; }
    this.nodes.push(node);
  }
}

function documentOf(root, all) {
  return { documentElement: root, getElementsByTagNameNS: (_, name) => all.filter((element) => element.localName === name) };
}

export class DOMParser {
  parseFromString(text) {
    const all = [], open = [];
    let root = null, at = 0;
    const broken = () => { const error = new XmlElement("parsererror", {}); return documentOf(error, [error]); };
    const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/gy;
    for (let match; at < text.length; at = token.lastIndex) {
      match = token.exec(text);
      if (!match) return broken();
      const [, cdata, closing, name, attributes, alone, words] = match;
      if (cdata !== undefined || words !== undefined) {
        if (open.length) open.at(-1).add({ nodeType: cdata === undefined ? 3 : 4, data: cdata ?? plain(words), nextSibling: null });
        else if ((cdata ?? words).trim()) return broken();
      } else if (name && closing) {
        if (open.pop()?.tag !== name) return broken();
      } else if (name) {
        const element = new XmlElement(name, Object.fromEntries([...attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([, key, a, b]) => [key, plain(a ?? b)])));
        element.tag = name;
        if (open.length) open.at(-1).add(element);
        else if (root) return broken();
        else root = element;
        all.push(element);
        if (!alone) open.push(element);
      }
    }
    return root && !open.length ? documentOf(root, all) : broken();
  }
}
