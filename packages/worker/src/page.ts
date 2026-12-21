// Static script and styles of the vote page, served from `/_kp/` on the vote host. The page's CSP
// allows only same-origin scripts and styles, so neither is inlined.

export const VOTE_JS = `"use strict";
(() => {
  const NAME_KEY = "kostprobe.name";
  const $ = (id) => document.getElementById(id);
  const form = $("vote"), name = $("name"), comment = $("comment");
  const picked = $("picked"), error = $("error"), thanks = $("thanks");
  const buttons = [...document.querySelectorAll("button.pick")];
  let choice;

  // Fit each phone frame to the screen width (never above 1:1), so a phone shows one column.
  const fit = () => {
    for (const f of document.querySelectorAll(".frame")) {
      const w = Number(f.dataset.w), h = Number(f.dataset.h);
      const s = Math.min(1, (Math.min(innerWidth, 1200) - 64) / w);
      f.style.width = w * s + "px";
      f.style.height = h * s + "px";
      const i = f.querySelector("iframe");
      i.style.transform = "scale(" + s + ")";
    }
  };
  fit();
  addEventListener("resize", fit);

  try { name.value = localStorage.getItem(NAME_KEY) || ""; } catch {}

  for (const b of buttons)
    b.addEventListener("click", () => {
      choice = b.dataset.item;
      for (const o of buttons) {
        const on = o === b;
        o.setAttribute("aria-pressed", String(on));
        o.textContent = (on ? "✓ " : "") + o.textContent.replace(/^✓ /, "");
      }
      const label = b.closest("section").querySelector("h2").childNodes[1].textContent;
      picked.textContent = "Your vote: " + label.trim();
      $("name").focus();
    });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.textContent = "";
    const who = name.value.trim();
    if (!choice) return void (error.textContent = "Pick an option first.");
    if (!who) {
      error.textContent = "Please give your name.";
      return name.focus();
    }
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
      const body = { name: who, itemId: choice };
      if (comment.value.trim()) body.comment = comment.value.trim();
      const res = await fetch("vote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || (res.status === 410 ? "This link has expired." : "Your vote was not saved. Try again."));
      try { localStorage.setItem(NAME_KEY, who); } catch {}
      form.hidden = true;
      for (const b of buttons) b.disabled = true;
      thanks.textContent = "Thanks, " + who + ". The owner will decide.";
      thanks.hidden = false;
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });
})();
`;

export const VOTE_CSS = `*,*::before,*::after{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1c1917;background:#f5f5f4}
main{max-width:1200px;margin:0 auto;padding:16px}
header{background:#fff;border:1px solid #d6d3d1;border-radius:16px;padding:16px 20px}
h1{margin:4px 0;font-size:1.4rem;color:#172554}
h2{margin:0;font-size:1rem;display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.meta{margin:0;font-size:.875rem;color:#57534e}
.brief{margin:8px 0}
.num{display:inline-block;border-radius:4px;background:#e7e5e4;padding:0 6px;font-size:.875rem}
.badge{border-radius:999px;background:#1e3a8a;color:#fff;padding:1px 8px;font-size:.75rem;font-weight:500}
.cols{display:flex;gap:16px;overflow-x:auto;padding:16px 4px;scroll-snap-type:x mandatory}
.col{flex:none;scroll-snap-align:center;display:flex;flex-direction:column;gap:8px;max-width:calc(100vw - 32px)}
.bet{margin:0;font-size:.875rem;color:#44403c}
.frame{width:300px;height:640px;overflow:hidden;border:6px solid #1c1917;border-radius:2rem;background:#fff;box-sizing:content-box}
.frame iframe{border:0;transform-origin:0 0;display:block}
button{font:inherit;cursor:pointer;border-radius:8px;padding:8px 12px}
.pick{border:1px solid #1e3a8a;background:#fff;color:#172554;font-weight:500}
.pick[aria-pressed=true]{background:#1e3a8a;color:#fff}
.submit{border:0;background:#1e3a8a;color:#fff;font-weight:500;padding:10px 16px}
.submit:disabled,.pick:disabled{opacity:.6;cursor:default}
.form{display:flex;flex-direction:column;gap:10px;max-width:480px;background:#fff;border:1px solid #d6d3d1;border-radius:16px;padding:16px 20px}
label{display:flex;flex-direction:column;gap:4px;font-size:.875rem}
input,textarea{font:inherit;border:1px solid #a8a29e;border-radius:8px;padding:8px}
#picked{margin:0;font-weight:500}
#error{margin:0;color:#991b1b}
#error:empty{display:none}
#thanks{font-weight:500;color:#14532d;background:#fff;border:1px solid #d6d3d1;border-radius:16px;padding:16px 20px;max-width:480px}
:focus-visible{outline:3px solid #2563eb;outline-offset:2px}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
`;
