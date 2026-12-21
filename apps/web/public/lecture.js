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
  // Keep the shell self-contained. Loading the application catalogue here
  // would also require its module graph to be available in airplane mode.
  const messages = {
    title: ["Liseuse hors ligne", "Offline reader"],
    info: [
      "Copies figées sur cet appareil. Leur contenu a pu changer depuis. Chaque copie expire même si tu ne la lis pas.",
      "These snapshots are stored on this device. The originals may have changed. Copies expire even if you leave them unread.",
    ],
    pass: ["Phrase secrète de la copie", "Copy passphrase"],
    close: ["Verrouiller la lecture", "Lock reader"],
    at: ["Copie du", "Copied on"],
    until: ["Expiration le", "Expires on"],
    opening: ["Déchiffrement…", "Decrypting…"],
    failed: [
      "Phrase incorrecte ou copie indisponible.",
      "Incorrect passphrase or unavailable copy.",
    ],
    clear: ["Effacer toutes les copies", "Erase all copies"],
    locked: [
      "Déverrouille MoonAgentic sur cet appareil pour continuer.",
      "Unlock MoonAgentic on this device to continue.",
    ],
    help: [
      "Saisis la phrase puis choisis la copie à ouvrir.",
      "Enter your passphrase, then choose a copy to open.",
    ],
    empty: ["Aucune copie valide sur cet appareil.", "No valid copies on this device."],
    open: ["Ouvrir la copie", "Open copy"],
    remove: ["Effacer", "Erase"],
    confirm: ["Confirmer l’effacement", "Confirm erasure"],
    unavailable: ["Stockage local indisponible.", "Local storage unavailable."],
  };
  let english = false,
    region = "fr-FR";
  const label = (id) => messages[id][english ? 1 : 0];
  function localize() {
    english = localStorage.getItem("moonagentic.language") === "en";
    const selected = localStorage.getItem("moonagentic.region");
    region = ["fr-FR", "fr-CA", "fr-BE", "fr-CH", "en-US", "en-GB", "en-CA", "en-AU"].includes(
      selected,
    )
      ? selected
      : english
        ? "en-US"
        : "fr-FR";
    document.documentElement.lang = english ? "en" : "fr";
    document.title = label("title") + " · MoonAgentic";
    node("h1").textContent = label("title");
    node("main > p").textContent = label("info");
    node("label").textContent = label("pass");
    node("#close").textContent = label("close");
  }
  function when(at) {
    const date = new Date(at);
    const day = date.toLocaleDateString(region, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    return day + " · " + date.toLocaleTimeString(region, { hour: "2-digit", minute: "2-digit" });
  }
  const stamp = (r) => `${label("at")} ${when(r.at)} · ${label("until")} ${when(r.until)}`;
  const locked = () =>
    localStorage.getItem("moonagentic.appLocked") === "1" ||
    document.cookie.split(/;\s*/).includes("moonagentic-locked=1");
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
    status.textContent = label("opening");
    const value = phrase.value;
    phrase.value = "";
    try {
      if (!value || locked() || !read(prefix + r.id)) throw Error();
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
      if (locked() || !current || JSON.stringify(current) !== JSON.stringify(r)) return render();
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
        status.textContent = label("failed");
        phrase.focus();
      }
    }
  }
  function render() {
    close();
    clearTimeout(timer);
    list.replaceChildren();
    clear.hidden = true;
    try {
      localize();
      clear.textContent = label("clear");
      if (locked()) {
        status.textContent = label("locked");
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
      status.textContent = label(rows.length ? "help" : "empty");
      if (!rows.length) return;
      const expiry = Math.min(...rows.map((r) => r.until));
      timer = setTimeout(render, Math.max(1, expiry - Date.now() + 1));
      rows
        .sort((a, b) => b.at - a.at)
        .forEach((r, i) => {
          const card = document.createElement("section"),
            dates = document.createElement("p"),
            unlock = document.createElement("button"),
            remove = document.createElement("button");
          dates.textContent = stamp(r);
          unlock.textContent = `${label("open")} ${i + 1}`;
          unlock.onclick = () => void open(r);
          remove.textContent = label("remove");
          remove.onclick = () => {
            localStorage.removeItem(prefix + r.id);
            render();
          };
          card.append(dates, unlock, remove);
          list.append(card);
        });
      clear.hidden = false;
      clear.onclick = () => {
        clear.textContent = label("confirm");
        clear.onclick = () => {
          for (const r of rows) localStorage.removeItem(prefix + r.id);
          render();
        };
      };
    } catch {
      status.textContent = label("unavailable");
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
    if (
      !e.key ||
      e.key.startsWith(prefix) ||
      ["moonagentic.appLocked", "moonagentic.language", "moonagentic.region"].includes(e.key)
    )
      render();
  });
  try {
    if (typeof BroadcastChannel === "function") {
      const channel = new BroadcastChannel("moonagentic.appLock");
      channel.onmessage = (event) => {
        if (event.data === "locked" || event.data === "open") render();
      };
    }
  } catch {
    /* BroadcastChannel unavailable */
  }
  render();
})();
