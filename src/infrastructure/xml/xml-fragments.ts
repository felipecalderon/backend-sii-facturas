import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';

interface XmlFragment {
  path: string;
  start: number;
  end: number;
  openingTag: string;
}

// Keep the original character ranges. Serializing DOM nodes can add inherited
// namespace declarations or change whitespace inside a signature reference.
export function findXmlFragments(xml: string, ...paths: string[]): XmlFragment[] {
  const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)(?:[^<>"']|"[^"]*"|'[^']*')*>|</g;
  const open: Array<XmlFragment & { name: string }> = [];
  const fragments: XmlFragment[] = [];

  for (const match of xml.matchAll(tokens)) {
    const [tag, closing, name] = match;
    const start = match.index;
    const end = start + tag.length;
    if (!name) {
      if (tag === '<') {
        throw new FiscalValidationError('El XML contiene una declaración o etiqueta inválida');
      }
      continue;
    }

    if (closing) {
      const element = open.pop();
      if (element?.name !== name) {
        throw new FiscalValidationError('El XML contiene etiquetas de cierre no coincidentes');
      }
      if (paths.includes(element.path)) fragments.push({ ...element, end });
      continue;
    }

    const localName = name.slice(name.lastIndexOf(':') + 1);
    const parent = open.at(-1);
    const path = parent ? `${parent.path}/${localName}` : localName;
    const element = { name, path, start, end, openingTag: tag };
    if (tag.endsWith('/>')) {
      if (paths.includes(path)) fragments.push(element);
    } else {
      open.push(element);
    }
  }

  if (open.length) {
    throw new FiscalValidationError('El XML contiene etiquetas sin cierre');
  }
  return fragments;
}

export function readXmlAttribute(openingTag: string, name: string): string | undefined {
  const attributes = /\s+([\w:.-]+)\s*=\s*(["'])([\s\S]*?)\2/g;
  return Array.from(openingTag.matchAll(attributes)).find(([, key]) => key === name)?.[3];
}
