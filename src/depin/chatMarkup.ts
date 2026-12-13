import DOMPurify from "dompurify";

// Bot replies can contain raw HTML. Keep formatting, never load media or
// accept controls, custom styles, IDs or handlers supplied by the sender.
export function sanitizeChatMarkup(html: string): string {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      "p", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol",
      "li", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "a",
      "table", "thead", "tbody", "tr", "th", "td",
    ],
    ALLOWED_ATTR: ["href"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: /^https:\/\//i,
  });
  const container = document.createElement("div");
  if (!fragment) return "";
  container.append(fragment);
  for (const link of container.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  return container.innerHTML;
}
