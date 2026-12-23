import { ALPINE_LINKS, type ChatLinks } from "./content/alpineLinks";
import { storeOf, type ChatTarget } from "./targets";

/**
 * The pages the widget links to. Alpine's come from the site-redesign crosswalk. A store with no map yet (Cozy)
 * gets no links, so every product mention shows as plain text and the contact button falls back to the phone number.
 */
export function getLinks(target: ChatTarget): ChatLinks {
  if (storeOf(target) === "alpine") return ALPINE_LINKS;
  return { contactUrl: null, phone: "", series: {}, products: {} };
}
