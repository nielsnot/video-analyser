// A small text box next to the mouse, for naming a marker or a pin. (The
// browser's prompt() is not available in every Tauri webview.)

/**
 * Ask for a short text at client position (x, y). Resolves with the text
 * (possibly empty, to remove a label) or null when cancelled with Esc.
 */
export function askText({ x, y, value = "", placeholder = "Label", title = "Name this marker" }) {
  document.querySelector(".ask-text")?.remove();
  return new Promise((resolve) => {
    const form = document.createElement("form");
    form.className = "ask-text";
    form.innerHTML = `<label><span></span><input type="text" maxlength="40" autocomplete="off" spellcheck="false" /></label>`;
    form.querySelector("span").textContent = title;
    const input = form.querySelector("input");
    input.value = value;
    input.placeholder = placeholder;
    document.body.append(form);
    // Keep it on screen.
    const r = form.getBoundingClientRect();
    form.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, x + 10))}px`;
    form.style.top = `${Math.max(8, Math.min(window.innerHeight - r.height - 8, y + 10))}px`;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      form.remove();
      resolve(v);
    };
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      finish(input.value.trim());
    });
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation(); // not a shortcut
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(null);
      }
    });
    input.addEventListener("blur", () => finish(input.value.trim()));
    input.focus();
    input.select();
  });
}
