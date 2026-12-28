// The pages of the unsubscribe route (D-051). Each one is a complete HTML page in a string. They
// need no script, no outside font and no image, so nothing here loads from another host and a
// reader's device tells nobody that they opened the page.
//
// Text from outside reaches a page in one place only: the sender name, which a customer typed.
// It always goes through `escapeHtml`.

const SPECIAL: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => SPECIAL[char] ?? char);
}

// The policy for every page. Nothing may load from anywhere. Only inline style is allowed, and the
// form may post only back to this host. No other page may frame this one.
export const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

// Colors pass WCAG 2.2 AA in light and dark. The button is the brand cobalt in light mode.
// A system font is used on purpose: a web font would load from another host.
const STYLE = `
:root{color-scheme:light dark;--bg:#ffffff;--fg:#1a1a1a;--muted:#555555;--accent:#2564e0;--accent-fg:#ffffff;--line:#d0d4dc}
@media (prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#f2f3f5;--muted:#b4b9c2;--accent:#7ea6ff;--accent-fg:#0b1220;--line:#2c313a}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.5}
main{max-width:30rem;margin:0 auto;padding:3rem 1.25rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem}
p{margin:0 0 1rem}
.muted{color:var(--muted)}
.status{display:flex;align-items:center;gap:.5rem;font-weight:600;margin:0 0 1rem}
.status svg{flex:none;width:1.5rem;height:1.5rem}
button{font:inherit;font-weight:600;min-height:2.75rem;padding:.5rem 1.25rem;border:0;border-radius:.5rem;background:var(--accent);color:var(--accent-fg);cursor:pointer}
button:focus-visible{outline:3px solid var(--fg);outline-offset:3px}
`
  .replace(/\n/g, "")
  .trim();

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m8 12.5 3 3 5-6"/></svg>';
const WARNING_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4M12 17.5v.01"/></svg>';

const KEEP_NOTE =
  '<p class="muted">You will still get emails that you need, such as receipts and password resets.</p>';

// Shown for a GET. It changes nothing. The button posts to this same address.
export function confirmPage(sender: string): string {
  return page(
    "Unsubscribe",
    `<h1>Unsubscribe from marketing emails</h1>
<p>You are about to stop marketing emails from <strong>${escapeHtml(sender)}</strong>.</p>
${KEEP_NOTE}
<form method="post"><button type="submit">Unsubscribe</button></form>`,
  );
}

// Shown after a POST that worked, also when the person was already unsubscribed.
export function donePage(sender: string): string {
  return page(
    "You are unsubscribed",
    `<p class="status">${CHECK_ICON}<span>Done</span></p>
<h1>You are unsubscribed</h1>
<p>You will not get marketing emails from <strong>${escapeHtml(sender)}</strong> any more.</p>
${KEEP_NOTE}`,
  );
}

// Shown for a link that is cut off, changed, or for an email that is gone. One page for all of
// them, so the page never tells anyone which one it was.
export function invalidLinkPage(): string {
  return page(
    "This link does not work",
    `<p class="status">${WARNING_ICON}<span>Link not valid</span></p>
<h1>This link does not work</h1>
<p>The link may be cut off or changed. Open the email again and use the unsubscribe link in it.</p>
<p class="muted">If you still get emails that you do not want, reply to the sender and ask them to stop.</p>`,
  );
}

// Shown when something broke on our side. It says nothing about the cause.
export function errorPage(): string {
  return page(
    "Something went wrong",
    `<p class="status">${WARNING_ICON}<span>Error</span></p>
<h1>Something went wrong</h1>
<p>We could not finish. Try again in a moment. You did not unsubscribe yet.</p>`,
  );
}

// Shown for a method that this route does not use.
export function methodNotAllowedPage(): string {
  return page(
    "Method not allowed",
    `<p class="status">${WARNING_ICON}<span>Not allowed</span></p>
<h1>This page cannot be used that way</h1>
<p>Open the unsubscribe link from your email in a browser.</p>`,
  );
}
