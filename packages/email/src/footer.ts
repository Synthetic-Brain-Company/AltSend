// The visible unsubscribe footer of a marketing email (D-120). Every marketing email also has the
// one-click headers (List-Unsubscribe and List-Unsubscribe-Post), but a person who reads the
// email in a mail app that hides them still needs a link in the words. It is added when the email
// is built, so it is never saved in the broadcast and a person who approves a send can read it in
// the preview. It has no I/O. Same input gives the same output, so a retry builds the same email.

// What the preview shows in place of the real link. The real link is made for each email.
const UNSUBSCRIBE_PLACEHOLDER = "[unsubscribe link]";

const NOTE = "You get this email because you agreed to hear from the sender.";
const LINK_TEXT = "Unsubscribe";

export type Footer = { text: string; html: string };

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// The footer for one link, as plain text and as HTML. The text goes at the end of the text body.
// The HTML goes before the closing body tag, or at the end when there is none. The grey is dark
// enough to read on white.
export function unsubscribeFooter(url: string): Footer {
  return {
    text: `--\n${NOTE}\n${LINK_TEXT}: ${url}\n`,
    html:
      '<div style="margin-top:24px;padding-top:12px;border-top:1px solid #dddddd;font-size:12px;color:#666666;">' +
      `<p style="margin:0 0 4px 0;">${NOTE}</p>` +
      `<p style="margin:0;"><a href="${escapeHtml(url)}">${LINK_TEXT}</a></p>` +
      "</div>",
  };
}

const CLOSING_BODY = /<\/body\s*>(?![\s\S]*<\/body\s*>)/i;

// Puts the footer at the end of a text body, after a blank line.
export function addToText(text: string, footer: Footer): string {
  return `${text.trimEnd()}\n\n${footer.text}`;
}

// Puts the footer before the last closing body tag, or at the end when there is none.
export function addToHtml(html: string, footer: Footer): string {
  const at = html.search(CLOSING_BODY);
  return at === -1
    ? `${html}${footer.html}`
    : `${html.slice(0, at)}${footer.html}${html.slice(at)}`;
}

// The footer as a preview shows it (D-120): the link is a placeholder, because each email gets
// its own link when it is built.
export function previewFooter(): Footer {
  return unsubscribeFooter(UNSUBSCRIBE_PLACEHOLDER);
}
