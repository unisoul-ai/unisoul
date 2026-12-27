import { parse, type DefaultTreeAdapterTypes } from 'parse5';

export type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.ChildNode;
type Parent = DefaultTreeAdapterTypes.ParentNode;

export function parseHtml(html: string): DefaultTreeAdapterTypes.Document {
  return parse(html);
}

export function attr(element: Element, name: string): string | undefined {
  return element.attrs.find((a) => a.name === name)?.value;
}

export function isElement(node: Node): node is Element {
  return 'tagName' in node;
}

/** Elements in document order. A skipped element's children are skipped too. No recursion. */
export function* elements(root: Parent, skip?: (e: Element) => boolean): Generator<Element> {
  const stack: Node[] = [...root.childNodes].reverse();
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!isElement(node) || skip?.(node)) continue;
    yield node;
    for (let i = node.childNodes.length - 1; i >= 0; i -= 1) {
      stack.push(node.childNodes[i] as Node);
    }
  }
}

const INLINE = new Set(
  'a abbr b bdi bdo cite code data dfn em font i kbd label mark q s samp small span strong sub sup time u var wbr'.split(
    ' ',
  ),
);
const NOT_TEXT = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object']);

export function isHidden(element: Element): boolean {
  return (
    attr(element, 'hidden') !== undefined ||
    /display\s*:\s*none/i.test(attr(element, 'style') ?? '')
  );
}

/** Visible text with single spaces. Block boundaries count as a space. */
export function textOf(root: Element, skip?: (e: Element) => boolean, maxNodes = 5000): string {
  const parts: string[] = [];
  const stack: (Node | ' ')[] = [...root.childNodes].reverse();
  let visited = 0;
  for (let node = stack.pop(); node && visited < maxNodes; node = stack.pop(), visited += 1) {
    if (node === ' ') {
      parts.push(' ');
    } else if (node.nodeName === '#text') {
      parts.push((node as DefaultTreeAdapterTypes.TextNode).value);
    } else if (isElement(node)) {
      if (NOT_TEXT.has(node.tagName) || isHidden(node) || skip?.(node)) continue;
      const block = !INLINE.has(node.tagName);
      if (block) {
        parts.push(' ');
        stack.push(' ');
      }
      for (let i = node.childNodes.length - 1; i >= 0; i -= 1) {
        stack.push(node.childNodes[i] as Node);
      }
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu;

/** Words separated by spaces, plus one per two characters in scripts written without spaces. */
export function countWords(text: string): number {
  const unspaced = text.match(CJK)?.length ?? 0;
  const spaced = text.replace(CJK, ' ').match(/[\p{L}\p{N}][^\s]*/gu)?.length ?? 0;
  return spaced + Math.ceil(unspaced / 2);
}
