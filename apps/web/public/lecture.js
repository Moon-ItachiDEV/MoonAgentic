// Deliberately independent of the app, its credentials and its transport.
// Only the encrypted local records created by sealReport() are opened here.
(() => {
  "use strict";
  const prefix = "moonagentic.offline.";
  const node = (s) => document.querySelector(s);
  const phrase = node("#phrase"),
    shelf = node("#shelf"),
    list = node("#list"),
    status = node("#status"),
    clear = node("#clear"),
    article = node("article");
  const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const text = (s) => new TextEncoder().encode(s);
  const stamp = (r) =>
    `Copie du ${new Date(r.at).toLocaleString("fr-FR")} · Expiration le ${new Date(r.until).toLocaleString("fr-FR")}`;
  let epoch = 0,
    timer;
  function read(k) {
    try {
      const r = JSON.parse(localStorage.getItem(k));
      if (
        r?.v === 1 &&
        k === prefix + r.id &&
        Number.isSafeInteger(r.at) &&
        Number.isSafeInteger(r.until) &&
        r.at <= Date.now() &&
        r.until > Date.now() &&
        r.until - r.at <= 28800000
      )
        return r;
    } catch {
      /* expired or unreadable */
    }
  }
  function close() {
    epoch++;
    phrase.value = "";
    article.hidden = true;
    shelf.hidden = false;
    node("h2").textContent = "";
    node("pre").textContent = "";
    node("#stamp").textContent = "";
  }
  async function open(r) {
    const run = ++epoch;
    status.textContent = "Déchiffrement…";
    const value = phrase.value;
    phrase.value = "";
    try {
      if (!value || !read(prefix + r.id)) throw Error();
      const raw = await crypto.subtle.importKey("raw", text(value), "PBKDF2", false, ["deriveKey"]);
      const key = await crypto.subtle.deriveKey(
        { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: decode(r.salt) },
        raw,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"],
      );
      const { v, id, scope, at, until } = r;
      const bytes = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: decode(r.iv),
          additionalData: text(JSON.stringify({ v, id, scope, at, until })),
        },
        key,
        decode(r.data),
      );
      if (run !== epoch || document.hidden) return;
      const current = read(prefix + r.id);
      if (!current || JSON.stringify(current) !== JSON.stringify(r)) return render();
      const payload = JSON.parse(new TextDecoder().decode(bytes));
      new Uint8Array(bytes).fill(0);
      shelf.hidden = true;
      article.hidden = false;
      node("h2").textContent = payload.title;
      node("#stamp").textContent = stamp(r);
      node("pre").textContent = payload.body;
      node("#close").focus();
    } catch {
      if (run === epoch) {
        status.textContent = "Phrase incorrecte ou copie indisponible.";
        phrase.focus();
      }
    }
  }
  function render() {
    close();
    clearTimeout(timer);
    list.replaceChildren();
    clear.hidden = true;
    clear.textContent = "Effacer toutes les copies";
    try {
      if (localStorage.getItem("moonagentic.appLocked") === "1") {
        status.textContent = "Déverrouille MoonAgentic sur cet appareil pour continuer.";
        phrase.disabled = true;
        return;
      }
      phrase.disabled = false;
      const rows = [];
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k?.startsWith(prefix)) continue;
        const r = read(k);
        if (r) rows.push(r);
        else localStorage.removeItem(k);
      }
      status.textContent = rows.length
        ? "Saisis la phrase puis choisis la copie à ouvrir."
        : "Aucune copie valide sur cet appareil.";
      if (!rows.length) return;
      const expiry = Math.min(...rows.map((r) => r.until));
      timer = setTimeout(render, Math.max(1, expiry - Date.now() + 1));
      rows
        .sort((a, b) => b.at - a.at)
        .forEach((r, i) => {
          const card = document.createElement("section"),
            label = document.createElement("p"),
            unlock = document.createElement("button"),
            remove = document.createElement("button");
          label.textContent = stamp(r);
          unlock.textContent = `Ouvrir la copie ${i + 1}`;
          unlock.onclick = () => void open(r);
          remove.textContent = "Effacer";
          remove.onclick = () => {
            localStorage.removeItem(prefix + r.id);
            render();
          };
          card.append(label, unlock, remove);
          list.append(card);
        });
      clear.hidden = false;
      clear.onclick = () => {
        clear.textContent = "Confirmer l’effacement";
        clear.onclick = () => {
          for (const r of rows) localStorage.removeItem(prefix + r.id);
          render();
        };
      };
    } catch {
      status.textContent = "Stockage local indisponible.";
    }
  }
  node("#close").onclick = () => {
    render();
    phrase.focus();
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") render();
  });
  window.addEventListener("pagehide", close);
  window.addEventListener("pageshow", render);
  document.addEventListener("visibilitychange", () => (document.hidden ? close() : render()));
  window.addEventListener("storage", (e) => {
    if (!e.key || e.key.startsWith(prefix) || e.key === "moonagentic.appLocked") render();
  });
  render();
})();
