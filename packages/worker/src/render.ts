import type { Page } from "./index.ts";

/** Everything the owner or the agent wrote is escaped; nothing is rendered as HTML. */
export const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

function expiresIn(expiresAt: number, now: number): string {
  const h = Math.max(1, Math.round((expiresAt - now) / 3_600_000));
  return h < 48 ? `${h} hour${h === 1 ? "" : "s"}` : `${Math.round(h / 24)} days`;
}

const shell = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} · Kostprobe</title>
<link rel="stylesheet" href="/_kp/vote.css">
</head>
<body>
${body}
</body>
</html>
`;

/**
 * The shared vote page (spec §6 "Shared page"): the round's columns as live prototypes, one vote
 * button per column, a name and a comment field. `/_kp/vote.js` posts the vote.
 */
export function renderVotePage(
  page: Page,
  protoBase: string,
  expiresAt: number,
  now = Date.now(),
): string {
  const { width, height } = page.viewport;
  const cols = page.columns
    .map((c, i) => {
      const id = escapeHtml(c.id);
      const label = escapeHtml(c.label);
      return `<section class="col" aria-labelledby="col-${id}">
  <h2 id="col-${id}"><span class="num" aria-hidden="true">${i + 1}</span>${label}${
    c.recommended ? ' <span class="badge">Agent’s pick</span>' : ""
  }</h2>
  <p class="bet">${escapeHtml(c.bet)}</p>
  <div class="frame" data-w="${width}" data-h="${height}">
    <iframe title="Prototype: ${label}" src="${escapeHtml(`${protoBase}/${c.id}/${c.entry}`)}" sandbox="allow-scripts" referrerpolicy="no-referrer" width="${width}" height="${height}"></iframe>
  </div>
  <button type="button" class="pick" data-item="${id}" aria-pressed="false">Vote for ${label}</button>
</section>`;
    })
    .join("\n");
  return shell(
    page.title,
    `<main>
<header>
  <p class="meta">Shared for your vote · expires in ${expiresIn(expiresAt, now)}</p>
  <h1>${escapeHtml(page.title)}</h1>
  <p class="brief">${escapeHtml(page.brief)}</p>
  <p class="meta">Which option feels better to you? Your vote advises; the owner decides.</p>
</header>
<div class="cols">
${cols}
</div>
<form id="vote" class="form" novalidate>
  <p id="picked" role="status">No option picked yet.</p>
  <label>Your name<input id="name" name="name" maxlength="40" autocomplete="name" required></label>
  <label>Why? (optional)<textarea id="comment" name="comment" maxlength="500" rows="3"></textarea></label>
  <button type="submit" class="submit">Send vote</button>
  <p id="error" role="alert"></p>
</form>
<p id="thanks" role="status" hidden></p>
</main>
<script src="/_kp/vote.js" defer></script>`,
  );
}

export const renderGone = (): string =>
  shell(
    "Link expired",
    `<main><header><h1>This share link has expired.</h1>
<p class="brief">Ask the person who sent it for a new link.</p></header></main>`,
  );
