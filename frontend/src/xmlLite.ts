// Lille XML-læser til SVG og LightBurn, så importen også kan køre uden browser.

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export class XmlError extends Error {}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const MAX_DEPTH = 400;

function decode(s: string, entities: Record<string, string>): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[\w.-]+);/g, (all, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return NAMED[name] ?? entities[name] ?? all;
  });
}

/** Returnerer rodelementet og kommentarerne før det (hvor tegneprogrammer skriver deres navn). */
export function parseXml(source: string): { root: XmlNode; comments: string } {
  const entities: Record<string, string> = Object.create(null);
  const top: XmlNode = { name: '', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [top];
  const attrRe = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  const endRe = /\s*(\/?)>/y;
  const nameRe = /[^\s/>]+/y;
  let comments = '';
  let pos = 0;

  const until = (end: string, from: number): number => {
    const at = source.indexOf(end, from);
    if (at < 0) throw new XmlError('afbrudt');
    return at;
  };

  while (pos < source.length) {
    let lt = source.indexOf('<', pos);
    if (lt < 0) lt = source.length;
    if (lt > pos && stack.length > 1) stack[stack.length - 1].text += decode(source.slice(pos, lt), entities);
    if (lt >= source.length) break;

    if (source.startsWith('<!--', lt)) {
      const end = until('-->', lt + 4);
      if (!top.children.length) comments += source.slice(lt + 4, end);
      pos = end + 3;
    } else if (source.startsWith('<![CDATA[', lt)) {
      const end = until(']]>', lt + 9);
      stack[stack.length - 1].text += source.slice(lt + 9, end);
      pos = end + 3;
    } else if (source.startsWith('<?', lt)) {
      pos = until('?>', lt + 2) + 2;
    } else if (source.startsWith('<!', lt)) {
      const gt = until('>', lt);
      const bracket = source.indexOf('[', lt);
      let end = gt;
      if (bracket >= 0 && bracket < gt) {
        const close = until(']', bracket);
        for (const m of source.slice(bracket, close).matchAll(/<!ENTITY\s+([\w.-]+)\s+(?:"([^"]*)"|'([^']*)')/g)) {
          entities[m[1]] = m[2] ?? m[3];
        }
        end = until('>', close);
      }
      pos = end + 1;
    } else if (source[lt + 1] === '/') {
      const gt = until('>', lt);
      const name = source.slice(lt + 2, gt).trim();
      if (stack.length < 2 || stack[stack.length - 1].name !== name) throw new XmlError('forkert afslutning');
      stack.pop();
      pos = gt + 1;
    } else {
      nameRe.lastIndex = lt + 1;
      const nm = nameRe.exec(source);
      if (!nm) throw new XmlError('ugyldigt element');
      const node: XmlNode = { name: nm[0], attrs: Object.create(null), children: [], text: '' };
      let at = nameRe.lastIndex;
      for (;;) {
        attrRe.lastIndex = at;
        const a = attrRe.exec(source);
        if (!a) break;
        node.attrs[a[1]] = decode(a[2] ?? a[3], entities);
        at = attrRe.lastIndex;
      }
      endRe.lastIndex = at;
      const end = endRe.exec(source);
      if (!end) throw new XmlError('afbrudt');
      stack[stack.length - 1].children.push(node);
      if (!end[1]) {
        stack.push(node);
        if (stack.length > MAX_DEPTH) throw new XmlError('for mange niveauer');
      }
      pos = endRe.lastIndex;
    }
  }
  if (stack.length !== 1 || !top.children.length) throw new XmlError('afbrudt');
  return { root: top.children[0], comments };
}

export const child = (node: XmlNode, name: string): XmlNode | undefined => node.children.find((c) => c.name === name);
