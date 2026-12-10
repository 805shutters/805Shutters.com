import { parseDocument } from "htmlparser2";
import { getInnerHTML, getOuterHTML, removeElement } from "domutils";

// Only replace the homepage's top-level hero photo. Preserve editorial copy,
// links and subsequent project photos exactly as authored.
export function splitEditorialHero(html: string) {
  const doc = parseDocument(html);
  const hero = doc.children.find((node) => node.type === "tag" && node.attribs.class?.split(/\s+/).includes("hero"));
  if (!hero || hero.type !== "tag") return null;
  const photo = hero.children.find((node) => node.type === "tag" && node.name === "figure" && node.attribs.class?.split(/\s+/).includes("wp-block-image"));
  if (!photo) return null;
  removeElement(photo);
  const className = hero.attribs.class;
  const content = getInnerHTML(hero);
  removeElement(hero);
  return { className, content, remainder: getOuterHTML(doc) };
}
