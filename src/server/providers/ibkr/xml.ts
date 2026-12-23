import { parser } from "sax";

export interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const element = (name: string, attributes: Record<string, string>): XmlElement => ({
  name,
  attributes,
  children: [],
  text: "",
});

/** 严格模式下，内容不完整、标签不配对和自定义实体都会抛错，不会得到残缺的结果。 */
export function parseXml(source: string): XmlElement {
  const document = element("", {});
  const open = [document];
  const sax = parser(true);
  sax.onopentag = ({ name, attributes }) => {
    const child = element(name, attributes);
    open.at(-1)!.children.push(child);
    open.push(child);
  };
  sax.ontext = (text) => {
    open.at(-1)!.text += text;
  };
  sax.onclosetag = () => {
    open.pop();
  };
  sax.write(source).close();
  return document.children[0]!;
}

export const findChild = (parent: XmlElement, name: string) =>
  parent.children.find((child) => child.name === name);
