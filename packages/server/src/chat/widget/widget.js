/*
 * Website chat widget. One plain script: no libraries, no iframe, and nothing is ever put on the page with
 * innerHTML (all text goes in through textContent). Add it to a page with:
 *
 *   <script src="https://<chat host>/api/chat/widget.js" async></script>
 *
 * It asks the server how to look and whether chat is switched on for this website. The server decides which
 * store and environment the page belongs to from the page's own address, so the page cannot choose. While chat is
 * off for the page, the widget draws nothing at all.
 */
(function () {
  "use strict";
  if (window.__siteChatWidget) return;
  var scriptEl = document.currentScript;
  var base = null;
  try {
    base = scriptEl && scriptEl.src ? new URL(scriptEl.src).origin : null;
  } catch (e) {
    base = null;
  }
  if (!base) return;
  window.__siteChatWidget = true;

  var FETCH = { mode: "cors", credentials: "omit", cache: "no-store", redirect: "error" };
  var INPUT_MAX = 500;
  var SERVER_CONTENT_MAX = 1000;
  var HISTORY = 15;
  var TIMEOUT_MS = 50000;
  var GENERIC_ERROR = "Sorry, the assistant is unavailable right now.";
  var TIMEOUT_ERROR = "The assistant took too long to respond. Please try again.";

  function request(path, init) {
    return fetch(base + path, Object.assign({}, FETCH, init));
  }

  // The visitor's country, as Cloudflare reports it to their own browser (a free page every Cloudflare site serves). Best
  // effort: if the site is not behind Cloudflare or the page does not answer, chat works the same without it.
  var country = null;
  try {
    fetch("/cdn-cgi/trace", { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.ok ? r.text() : ""; })
      .then(function (t) {
        var m = /^loc=([A-Z]{2})$/m.exec(t || "");
        if (m && m[1] !== "XX" && m[1] !== "T1") country = m[1];
      })
      .catch(function () {});
  } catch (e) {}

  request("/api/chat/config")
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (cfg) {
      if (cfg && cfg.enabled === true) start(cfg);
    })
    .catch(function () { /* chat is optional: a failure here leaves the page exactly as it was */ });

  var SVG_NS = "http://www.w3.org/2000/svg";
  var ICONS = {
    message: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
    send: ["M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z", "m21.854 2.147-10.94 10.939"],
    x: ["M18 6 6 18", "m6 6 12 12"],
    up: ["M7 10v12", "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"],
    down: ["M17 14V2", "M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"]
  };
  function icon(name, size) {
    var s = document.createElementNS(SVG_NS, "svg");
    var attrs = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false" };
    Object.keys(attrs).forEach(function (k) { s.setAttribute(k, String(attrs[k])); });
    ICONS[name].forEach(function (d) {
      var p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      s.appendChild(p);
    });
    return s;
  }
  function el(tag, cls, attrs) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (attrs) Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }
  function text(node, value) {
    node.textContent = value;
    return node;
  }

  // ---- styling -----------------------------------------------------------------------------------------------
  var CSS = [
    ".sbot{font-size:14px;line-height:1.5;font-family:var(--sb-font);-webkit-text-size-adjust:100%}",
    ".sbot *,.sbot *::before,.sbot *::after{box-sizing:border-box}",
    ".sbot [hidden]{display:none!important}",
    ".sbot button,.sbot input{font:inherit;margin:0}",
    ".sbot svg{display:block}",
    ".sbot__sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}",
    ".sbot__panel{position:fixed;bottom:5rem;z-index:99999;width:340px;max-width:calc(100vw - 2rem);height:520px;max-height:calc(100vh - 7rem);display:flex;flex-direction:column;overflow:hidden;background:var(--sb-panel);color:var(--sb-panel-text);border:1px solid rgba(0,0,0,.14);border-radius:calc(var(--sb-radius) + 4px);box-shadow:0 25px 50px -12px rgba(0,0,0,.3)}",
    ".sbot--right .sbot__panel,.sbot--right .sbot__launcher{right:1rem}",
    ".sbot--left .sbot__panel,.sbot--left .sbot__launcher{left:1rem}",
    ".sbot__head{background:var(--sb-primary);color:var(--sb-primary-text);padding:.75rem 1rem;display:flex;align-items:center;justify-content:space-between;flex-shrink:0}",
    ".sbot__brand{display:flex;align-items:center;gap:.75rem;min-width:0}",
    ".sbot__badge{width:36px;height:36px;border-radius:50%;background:var(--sb-accent);color:var(--sb-accent-text);display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden}",
    ".sbot__badge img{width:100%;height:100%;object-fit:cover}",
    ".sbot__badge--mark img{width:68%;height:68%;object-fit:contain}",
    ".sbot__title{font-family:var(--sb-heading-font);text-transform:var(--sb-caps);font-weight:700;letter-spacing:.03em;font-size:14px;margin:0}",
    ".sbot__sub{font-size:11px;opacity:.8;margin:0;text-transform:none}",
    ".sbot__close{width:32px;height:32px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:0;background:transparent;color:inherit;cursor:pointer}",
    ".sbot__close:hover{background:rgba(255,255,255,.14)}",
    ".sbot__log{flex:1;overflow-y:auto;padding:1rem .75rem;display:flex;flex-direction:column;gap:.75rem}",
    ".sbot__row{display:flex;flex-direction:column;align-items:flex-start}",
    ".sbot__row--user{align-items:flex-end}",
    ".sbot__bubble{border-radius:var(--sb-radius);padding:.625rem .875rem;max-width:88%;overflow-wrap:anywhere;white-space:pre-wrap;line-height:1.55}",
    ".sbot__bubble--user{background:var(--sb-user);color:var(--sb-user-text);border-bottom-right-radius:3px}",
    ".sbot__bubble--bot{background:var(--sb-bot);color:var(--sb-bot-text);border:1px solid rgba(0,0,0,.14);border-bottom-left-radius:3px}",
    ".sbot__bubble--wide{max-width:100%;width:100%}",
    ".sbot a{color:inherit;text-decoration:underline;text-underline-offset:2px}",
    ".sbot__bubble--bot a{color:var(--sb-accent);font-weight:600}",
    ".sbot__contact{display:inline-block;margin-top:.5rem;padding:.4rem .8rem;border-radius:999px;background:var(--sb-accent);color:var(--sb-accent-text)!important;text-decoration:none!important;font-weight:600}",
    ".sbot--square .sbot__contact{display:block;width:100%;text-align:center;margin-top:.625rem;padding:.6rem .8rem;border-radius:8px;background:var(--sb-primary);color:var(--sb-primary-text)!important;font-family:var(--sb-heading-font);text-transform:var(--sb-caps);letter-spacing:.06em;font-size:12px;font-weight:700}",
    ".sbot--square .sbot__contact:hover{filter:brightness(1.25)}",
    ".sbot__rate{display:flex;gap:.25rem;margin:.25rem 0 0 .25rem}",
    ".sbot__rate button{width:28px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid transparent;background:transparent;color:inherit;opacity:.65;cursor:pointer}",
    ".sbot__rate button:hover{opacity:1;border-color:rgba(0,0,0,.25)}",
    ".sbot__rate button[aria-pressed=true]{opacity:1;background:var(--sb-accent);color:var(--sb-accent-text)}",
    ".sbot__matrix{overflow-x:auto;margin-top:.5rem}",
    ".sbot__table{border-collapse:collapse;width:100%;font-size:12px;overflow-wrap:normal;word-break:normal}",
    ".sbot__table th,.sbot__table td{border:1px solid rgba(0,0,0,.18);padding:.3rem .4rem;text-align:left;vertical-align:top}",
    ".sbot__table thead th{background:rgba(0,0,0,.06)}",
    ".sbot__note{font-size:11px;margin:.4rem 0 0;opacity:.85;white-space:normal}",
    ".sbot__typing{display:flex;gap:4px;padding:.5rem .75rem;background:var(--sb-bot);border:1px solid rgba(0,0,0,.14);border-radius:var(--sb-radius)}",
    ".sbot__typing span{width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.45;animation:sbot-bounce 1s infinite ease-in-out}",
    ".sbot__typing span:nth-child(2){animation-delay:.15s}.sbot__typing span:nth-child(3){animation-delay:.3s}",
    "@keyframes sbot-bounce{0%,80%,100%{transform:translateY(0)}40%{transform:translateY(-5px)}}",
    ".sbot__error{border:1px solid #b91c1c;background:#fef2f2;color:#7f1d1d;border-radius:8px;padding:.5rem .7rem;font-size:13px}",
    ".sbot__error a{color:#7f1d1d}",
    ".sbot__notice{font-size:9.5px;padding:.35rem .75rem 0;opacity:.8;margin:0}",
    ".sbot__who{display:flex;align-items:center;gap:.5rem;padding:.4rem .75rem 0;font-size:12px}",
    ".sbot__who label{white-space:nowrap;opacity:.85}",
    ".sbot__who input{flex:1;min-width:0;border:1px solid rgba(0,0,0,.35);border-radius:999px;padding:.25rem .7rem;background:#fff;color:#1a1a1a;font-size:12px}",
    ".sbot .sbot__who input:focus-visible{outline:2px solid var(--sb-accent);outline-offset:1px;border-color:var(--sb-accent)}",
    ".sbot__trap{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;opacity:0}",
    ".sbot__form{display:flex;gap:.5rem;padding:.6rem .75rem .75rem;flex-shrink:0}",
    ".sbot__input{flex:1;min-width:0;border:1px solid rgba(0,0,0,.35);border-radius:999px;padding:.5rem .9rem;background:#fff;color:#1a1a1a}",
    ".sbot__send{width:40px;height:40px;border-radius:50%;border:0;background:var(--sb-accent);color:var(--sb-accent-text);display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0}",
    ".sbot__send:disabled{opacity:.45;cursor:not-allowed}",
    ".sbot__launcher{position:fixed;bottom:1rem;z-index:99999;display:flex;align-items:center;gap:.6rem;border:2px solid var(--sb-accent);background:var(--sb-primary);color:var(--sb-primary-text);border-radius:999px;padding:.65rem 1.1rem;font-weight:700;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.28);font-family:var(--sb-heading-font);text-transform:var(--sb-caps);letter-spacing:.04em}",
    ".sbot--glow .sbot__launcher{box-shadow:0 0 18px var(--sb-glow)}",
    ".sbot--glow .sbot__launcher{width:280px;max-width:calc(100vw - 2rem);justify-content:center}",
    ".sbot--glow .sbot__launcher svg{color:var(--sb-accent)}",
    ".sbot__launcher-label{font-family:var(--sb-heading-font);font-weight:700;text-transform:var(--sb-caps);letter-spacing:.05em}",
    ".sbot button:focus-visible,.sbot input:focus-visible,.sbot a:focus-visible{outline:3px solid #2563eb;outline-offset:2px}",
    ".sbot .sbot__input:focus-visible{outline:2px solid var(--sb-accent);outline-offset:1px;border-color:var(--sb-accent)}",
    "@media (max-width:480px){.sbot__launcher-label{display:none}.sbot__launcher,.sbot--glow .sbot__launcher{padding:.75rem;width:auto}}",
    "@media (prefers-reduced-motion:reduce){.sbot__typing span{animation:none}}",
    "@media print{.sbot{display:none!important}}"
  ].join("\n");

  function glowColor(hex) {
    var n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + ",.45)";
  }
  function safeColor(value, fallback) {
    return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
  }

  // ---- text with links ---------------------------------------------------------------------------------------
  var PHONE_RE = /(?:\+?1[-. ]?)?\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/g;
  var LINK_RE = /\[([^\]\n]{1,120})\]\((\/[^)\s]{0,160})\)/g;

  function sameOriginHref(path) {
    if (typeof path !== "string" || !path) return null;
    try {
      var u = new URL(path, location.origin);
      return u.origin === location.origin && (u.protocol === "https:" || u.protocol === "http:") ? u.pathname + u.search + u.hash : null;
    } catch (e) {
      return null;
    }
  }
  /** Turns the bot's own link notation (/product/<code>, /products#<series>) into a real page on this site, or null. */
  function mapPath(path, links) {
    var m = /^\/product\/([a-z0-9-]+)$/.exec(path);
    if (m) return links.products && Object.prototype.hasOwnProperty.call(links.products, m[1]) ? sameOriginHref(links.products[m[1]]) : null;
    // Order lookups are not built yet, so "your order history" goes to the page where a shopper checks their own order.
    if (/^\/order-status\/?$/i.test(path)) return sameOriginHref(links.orderStatusUrl);
    // The bot sometimes writes a made-up contact link ("/contact"); send it to this site's real contact page.
    if (/^\/contact(?:-us)?(?:\.html)?\/?$/i.test(path)) return sameOriginHref(links.contactUrl);
    m = /^\/products(?:#([a-z0-9-]+))?$/.exec(path);
    if (m) {
      var slug = m[1] || "";
      return links.series && Object.prototype.hasOwnProperty.call(links.series, slug) ? sameOriginHref(links.series[slug]) : null;
    }
    return null;
  }

  function appendLinked(parent, content, links) {
    var tokens = [];
    var last = 0;
    var m;
    LINK_RE.lastIndex = 0;
    while ((m = LINK_RE.exec(content))) {
      if (m.index > last) tokens.push({ t: "text", v: content.slice(last, m.index) });
      tokens.push({ t: "link", label: m[1], path: m[2] });
      last = m.index + m[0].length;
    }
    if (last < content.length) tokens.push({ t: "text", v: content.slice(last) });
    tokens.forEach(function (tok) {
      if (tok.t === "link") {
        var href = mapPath(tok.path, links);
        if (href) parent.appendChild(text(el("a", "", { href: href }), tok.label));
        else parent.appendChild(document.createTextNode(tok.label)); // unmapped: plain text, never a broken link
        return;
      }
      var seg = tok.v;
      var pos = 0;
      var pm;
      PHONE_RE.lastIndex = 0;
      while ((pm = PHONE_RE.exec(seg))) {
        if (pm.index > pos) parent.appendChild(document.createTextNode(seg.slice(pos, pm.index)));
        var digits = pm[0].replace(/\D/g, "");
        if (digits.length === 10 || (digits.length === 11 && digits[0] === "1")) parent.appendChild(text(el("a", "", { href: "tel:" + digits }), pm[0]));
        else parent.appendChild(document.createTextNode(pm[0]));
        pos = pm.index + pm[0].length;
      }
      if (pos < seg.length) parent.appendChild(document.createTextNode(seg.slice(pos)));
    });
  }

  // ---- the widget --------------------------------------------------------------------------------------------
  function start(cfg) {
    if (document.querySelector(".sbot")) return;
    var style = cfg.style || {};
    var links = cfg.links || { contactUrl: null, phone: "", series: {}, products: {} };
    var name = String(style.assistantName || "Assistant").slice(0, 40);
    var launcherText = String(style.launcherText || "Chat").slice(0, 40);
    var greetingText = String(style.greeting || "Hi! How can I help?").split("{name}").join(name).slice(0, 300);
    var contactHref = sameOriginHref(links.contactUrl);
    var phoneDigits = String(links.phone || "").replace(/\D/g, "");
    var days = Number(cfg.retentionDays);

    var styleTag = el("style");
    styleTag.textContent = CSS;
    document.head.appendChild(styleTag);

    var root = el("div", "sbot sbot--" + (style.position === "left" ? "left" : "right") + (style.buttonShape === "square" ? " sbot--square" : "") + (style.launcherGlow === true ? " sbot--glow" : ""));
    var set = function (k, v) { root.style.setProperty(k, v); };
    set("--sb-primary", safeColor(style.primaryColor, "#1e1e1e"));
    set("--sb-primary-text", safeColor(style.primaryText, "#ffffff"));
    set("--sb-accent", safeColor(style.accentColor, "#b8460f"));
    set("--sb-accent-text", safeColor(style.accentText, "#ffffff"));
    set("--sb-panel", safeColor(style.panelBackground, "#f9fafb"));
    set("--sb-panel-text", safeColor(style.panelText, "#1e1e1e"));
    set("--sb-user", safeColor(style.userBubble, "#b8460f"));
    set("--sb-user-text", safeColor(style.userBubbleText, "#ffffff"));
    set("--sb-bot", safeColor(style.botBubble, "#ffffff"));
    set("--sb-bot-text", safeColor(style.botBubbleText, "#1e1e1e"));
    set("--sb-radius", Math.max(0, Math.min(24, Number(style.cornerRadius) || 16)) + "px");
    set("--sb-font", typeof cfg.fontStack === "string" && cfg.fontStack ? cfg.fontStack : "inherit");
    set("--sb-heading-font", typeof cfg.headingFontStack === "string" && cfg.headingFontStack ? cfg.headingFontStack : "var(--sb-font)");
    set("--sb-caps", style.uppercaseHeadings === true ? "uppercase" : "none");
    set("--sb-glow", glowColor(safeColor(style.accentColor, "#b8460f")));

    var messages = [{ role: "assistant", content: greetingText, greeting: true }];
    var replyCount = 0;
    var conversationId = null;
    var open = false;
    var busy = false;
    var error = null;
    var controller = null;
    var timer = null;
    var instantScroll = false;

    // Keep the conversation while the shopper moves between pages of this site (this tab only: sessionStorage is gone when the tab closes).
    var STORE_KEY = "sbot:v1";
    var KEEP_MS = 6 * 60 * 60 * 1000;
    var KEEP_MESSAGES = 40;
    var restoring = false;
    function store() { try { return window.sessionStorage; } catch (e) { return null; } }
    function save() {
      if (restoring) return;
      var st = store();
      if (!st) return;
      try {
        var real = messages.filter(function (m) { return !m.greeting; }).slice(-KEEP_MESSAGES);
        if (!real.length && !open) { st.removeItem(STORE_KEY); return; }
        st.setItem(STORE_KEY, JSON.stringify({ v: 1, ts: Date.now(), open: open, replyCount: replyCount, conversationId: conversationId, draft: input ? input.value.slice(0, INPUT_MAX) : "", name: nameInput ? nameInput.value.slice(0, 30) : "", messages: real }));
      } catch (e) { /* storage full or blocked: the chat still works, it just will not survive a page change */ }
    }
    function restore() {
      var st = store();
      if (!st) return false;
      var data;
      try { data = JSON.parse(st.getItem(STORE_KEY) || "null"); } catch (e) { data = null; }
      if (!data || data.v !== 1 || typeof data.ts !== "number" || Date.now() - data.ts > KEEP_MS || !Array.isArray(data.messages)) return false;
      var kept = [];
      data.messages.forEach(function (m) {
        if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string" || m.content.length > 6000) return;
        var o = { role: m.role, content: m.content };
        if (m.role === "assistant") {
          o.suggestContact = !!m.suggestContact;
          o.contactSubject = typeof m.contactSubject === "string" ? m.contactSubject.slice(0, 40) : "";
          o.pricingMatrix = m.pricingMatrix && Array.isArray(m.pricingMatrix.rows) ? m.pricingMatrix : null;
          o.replyNumber = typeof m.replyNumber === "number" ? m.replyNumber : 0;
          o.rating = m.rating === "up" || m.rating === "down" ? m.rating : null;
        }
        kept.push(o);
      });
      var draft = typeof data.draft === "string" ? data.draft.slice(0, INPUT_MAX) : "";
      // A question that was still waiting for an answer when the page changed never got one: put it back in the box to send again.
      if (kept.length && kept[kept.length - 1].role === "user") draft = kept.pop().content.slice(0, INPUT_MAX);
      if (!kept.length && !draft && !data.open) return false;
      restoring = true;
      messages = messages.concat(kept);
      replyCount = typeof data.replyCount === "number" ? data.replyCount : 0;
      conversationId = typeof data.conversationId === "string" ? data.conversationId : null;
      input.value = draft;
      if (typeof data.name === "string") nameInput.value = data.name.slice(0, 30);
      instantScroll = true;
      restoring = false;
      return !!data.open;
    }

    var panel = el("div", "sbot__panel", { role: "dialog", "aria-modal": "true", "aria-label": name, id: "sbot-panel" });
    panel.hidden = true;

    var head = el("div", "sbot__head");
    var brand = el("div", "sbot__brand");
    var badge = el("div", "sbot__badge");
    var avatar = sameOriginHrefOrHttps(style.avatarUrl);
    if (avatar && /\/api\/chat\/avatar\/[a-z0-9-]+\.svg$/.test(avatar)) badge.className += " sbot__badge--mark";
    if (avatar) {
      var img = el("img", "", { src: avatar, alt: "", width: "36", height: "36" });
      img.addEventListener("error", function () { img.remove(); badge.appendChild(icon("message", 20)); });
      badge.appendChild(img);
    } else badge.appendChild(icon("message", 20));
    var titles = el("div");
    titles.append(text(el("p", "sbot__title"), String(style.headerTitle || name).slice(0, 60)), text(el("p", "sbot__sub"), String(style.tagline || "AI assistant").slice(0, 80)));
    brand.append(badge, titles);
    var closeBtn = el("button", "sbot__close", { type: "button", "aria-label": "Close chat" });
    closeBtn.appendChild(icon("x", 18));
    head.append(brand, closeBtn);

    var log = el("div", "sbot__log", { role: "log", "aria-live": "polite", "aria-relevant": "additions", tabindex: "0", "aria-label": "Conversation" });
    var status = el("div", "sbot__sr", { role: "status" });
    var noticeText = "AI answers can be wrong. Chats, and your name if you enter it, are saved" + (days > 0 ? " " + days + " days." : ".");
    var notice = text(el("p", "sbot__notice"), noticeText);

    var who = el("div", "sbot__who");
    var nameInput = el("input", "", { id: "sbot-name", type: "text", maxlength: "30", autocomplete: "given-name", placeholder: "First name" });
    who.append(text(el("label", "", { for: "sbot-name" }), "Your name (optional)"), nameInput);

    var form = el("form", "sbot__form", { novalidate: "" });
    // Hidden from people (off-screen, skipped by keyboard and screen readers, ignored by password managers). Only a script fills it in.
    var trap = el("input", "sbot__trap", { type: "text", name: "sbot_trap_x", tabindex: "-1", autocomplete: "off", "aria-hidden": "true", "data-lpignore": "true", "data-1p-ignore": "true", "data-bwignore": "true" });
    form.appendChild(trap);
    var label = text(el("label", "sbot__sr", { for: "sbot-input" }), "Your message");
    var input = el("input", "sbot__input", { id: "sbot-input", type: "text", placeholder: "Type your question...", maxlength: String(INPUT_MAX), autocomplete: "off" });
    var sendBtn = el("button", "sbot__send", { type: "submit", "aria-label": "Send message" });
    sendBtn.appendChild(icon("send", 17));
    form.append(label, input, sendBtn);
    panel.append(head, log, status, notice, who, form);
    root.appendChild(panel);

    var launcher = el("button", "sbot__launcher", { type: "button", "aria-controls": "sbot-panel", "aria-expanded": "false" });
    var launcherIcon = el("span");
    launcher.append(launcherIcon, text(el("span", "sbot__launcher-label"), launcherText));
    root.appendChild(launcher);
    document.body.appendChild(root);

    function sameOriginHrefOrHttps(url) {
      if (typeof url !== "string" || !url) return null;
      // The hub's own header images are served from the chat address, not from the page the widget sits on.
      if (/^\/api\/chat\/avatar\/[a-z0-9-]{1,30}\.svg$/.test(url)) return base + url;
      try {
        var u = new URL(url, location.origin);
        return u.protocol === "https:" ? u.href : null;
      } catch (e) {
        return null;
      }
    }
    function syncLauncher() {
      launcher.setAttribute("aria-expanded", String(open));
      launcher.setAttribute("aria-label", open ? "Close chat" : launcherText + " (opens a chat window)");
      launcherIcon.replaceChildren(icon(open ? "x" : "message", 20));
    }
    function syncSend() {
      sendBtn.disabled = busy || !input.value.trim();
    }
    function setOpen(v, restoreFocus, quiet) {
      open = v;
      panel.hidden = !open;
      // A window re-opened by itself on a new page must not trap the screen reader or take focus; one the shopper opened is a normal dialog.
      panel.setAttribute("aria-modal", quiet ? "false" : "true");
      syncLauncher();
      if (open) {
        render();
        if (!quiet) input.focus();
      } else if (restoreFocus) launcher.focus();
      save();
    }

    function contactNode(subject) {
      if (contactHref) {
        // Open the form on the matching "What can we help you with?" choice when the bot named one.
        var href = contactHref;
        if (subject) {
          var hash = href.indexOf("#");
          var base = hash >= 0 ? href.slice(0, hash) : href;
          href = base + (base.indexOf("?") >= 0 ? "&" : "?") + "contactSubject=" + encodeURIComponent(subject) + (hash >= 0 ? href.slice(hash) : "");
        }
        return text(el("a", "sbot__contact", { href: href }), "Go to Contact Form");
      }
      if (phoneDigits) return text(el("a", "sbot__contact", { href: "tel:" + phoneDigits }), "Call " + links.phone);
      return null;
    }

    function matrixNode(pm) {
      var wrap = el("div", "sbot__matrix");
      var table = el("table", "sbot__table");
      table.appendChild(text(el("caption", "sbot__sr"), "Current listed price comparison"));
      var thead = el("thead");
      var hr = el("tr");
      ["Brand / Product", "Capacity", "Current listed price"].forEach(function (h) { hr.appendChild(text(el("th", "", { scope: "col" }), h)); });
      thead.appendChild(hr);
      var tbody = el("tbody");
      (pm.rows || []).forEach(function (r) {
        if (!r || typeof r.brandProduct !== "string") return;
        var tr = el("tr");
        var c1 = el("th", "", { scope: "row" });
        var href = typeof r.productPath === "string" ? mapPath(r.productPath, links) : null;
        if (href) c1.appendChild(text(el("a", "", { href: href }), r.brandProduct));
        else c1.textContent = r.brandProduct;
        tr.append(c1, text(el("td"), String(r.capacity || "")), text(el("td"), String(r.listedPrice || "")));
        tbody.appendChild(tr);
      });
      table.append(thead, tbody);
      wrap.appendChild(table);
      if (typeof pm.note === "string") wrap.appendChild(text(el("p", "sbot__note"), pm.note));
      return wrap;
    }

    function rateNode(m) {
      var wrap = el("div", "sbot__rate", { role: "group", "aria-label": "Was this answer helpful?" });
      [["up", "Helpful"], ["down", "Not helpful"]].forEach(function (pair) {
        var b = el("button", "", { type: "button", "aria-label": pair[1], "aria-pressed": String(m.rating === pair[0]) });
        b.appendChild(icon(pair[0], 15));
        b.addEventListener("click", function () { rate(m, pair[0]); });
        wrap.appendChild(b);
      });
      return wrap;
    }

    function render() {
      var frag = document.createDocumentFragment();
      messages.forEach(function (m) {
        var user = m.role === "user";
        var row = el("div", "sbot__row" + (user ? " sbot__row--user" : ""));
        var bubble = el("div", "sbot__bubble " + (user ? "sbot__bubble--user" : "sbot__bubble--bot") + (m.pricingMatrix ? " sbot__bubble--wide" : ""));
        if (user) bubble.textContent = m.content;
        else {
          appendLinked(bubble, m.content, links);
          if (m.pricingMatrix) bubble.appendChild(matrixNode(m.pricingMatrix));
          if (m.suggestContact) {
            var c = contactNode(m.contactSubject);
            if (c) {
              bubble.appendChild(document.createElement("br"));
              bubble.appendChild(c);
            }
          }
        }
        row.appendChild(bubble);
        if (!user && !m.greeting && m.replyNumber) row.appendChild(rateNode(m));
        frag.appendChild(row);
      });
      if (busy) {
        var tr = el("div", "sbot__row");
        var dots = el("div", "sbot__typing", { "aria-hidden": "true" });
        dots.append(el("span"), el("span"), el("span"));
        tr.appendChild(dots);
        frag.appendChild(tr);
      }
      if (error) {
        var e = el("div", "sbot__error", { role: "alert" });
        e.appendChild(document.createTextNode(error + " "));
        var c2 = contactNode();
        if (c2) {
          c2.className = "";
          c2.textContent = contactHref ? "Contact us" : "Call " + links.phone;
          e.appendChild(c2);
        }
        frag.appendChild(e);
      }
      log.replaceChildren(frag);
      syncSend();
      if (open) log.scrollTo({ top: log.scrollHeight, behavior: instantScroll || matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      instantScroll = false;
      save();
    }

    function body() {
      var real = messages.filter(function (m) { return !m.greeting; }).slice(-HISTORY);
      while (real.length > 1 && real[0].role !== "user") real = real.slice(1);
      var out = { messages: real.map(function (m) { return { role: m.role, content: String(m.content).slice(0, SERVER_CONTENT_MAX) }; }), pageUrl: location.href };
      if (conversationId) out.conversationId = conversationId;
      if (country) out.country = country;
      var who = nameInput.value.trim().slice(0, 30);
      if (who) out.visitorName = who;
      if (trap.value) out.sbot_trap_x = trap.value;
      return out;
    }

    function finish() {
      clearTimeout(timer);
      timer = null;
      controller = null;
      busy = false;
      render();
    }

    function send() {
      var content = input.value.trim().slice(0, INPUT_MAX);
      if (!content || busy) return;
      input.value = "";
      error = null;
      messages.push({ role: "user", content: content });
      busy = true;
      status.textContent = "Assistant is typing";
      render();
      controller = new AbortController();
      var timedOut = false;
      timer = setTimeout(function () { timedOut = true; controller.abort(); }, TIMEOUT_MS);
      request("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body()), signal: controller.signal })
        .then(function (res) {
          return res.json().catch(function () { return null; }).then(function (data) {
            if (data && typeof data.conversationId === "string") conversationId = data.conversationId;
            if (res.ok && data && typeof data.reply === "string" && data.reply) {
              replyCount += 1;
              messages.push({ role: "assistant", content: data.reply, suggestContact: !!data.suggestContact, contactSubject: typeof data.contactSubject === "string" ? data.contactSubject.slice(0, 40) : "", pricingMatrix: data.pricingMatrix && Array.isArray(data.pricingMatrix.rows) ? data.pricingMatrix : null, replyNumber: replyCount, rating: null });
              status.textContent = "Assistant replied";
            } else {
              error = data && typeof data.error === "string" && data.error ? data.error.slice(0, 300) : GENERIC_ERROR;
              status.textContent = "";
            }
          });
        })
        .catch(function (e) {
          status.textContent = "";
          if (e && e.name === "AbortError" && !timedOut) error = null;
          else error = timedOut ? TIMEOUT_ERROR : GENERIC_ERROR;
        })
        .then(finish);
    }

    function rate(m, value) {
      if (!conversationId || m.rating === value) return;
      var before = m.rating;
      m.rating = value;
      render();
      request("/api/chat/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: conversationId, replyNumber: m.replyNumber, rating: value }) })
        .then(function (r) {
          if (!r.ok) throw new Error("rating not saved");
          status.textContent = "Thanks for the feedback";
        })
        .catch(function () {
          m.rating = before; // show the truth: it was not saved
          render();
        });
    }

    // Keep Tab inside the open chat window, and let Escape close it.
    panel.addEventListener("keydown", function (e) {
      if (e.key !== "Tab") return;
      var f = panel.querySelectorAll("button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])");
      if (!f.length) return;
      var first = f[0];
      var lastEl = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); first.focus(); }
    });
    form.addEventListener("submit", function (e) { e.preventDefault(); send(); });
    input.addEventListener("input", function () { syncSend(); save(); });
    launcher.addEventListener("click", function () { setOpen(!open, true); });
    closeBtn.addEventListener("click", function () { setOpen(false, true); });
    document.addEventListener("keydown", function (e) { if (open && e.key === "Escape") setOpen(false, true); });
    window.addEventListener("open-chat", function () { setOpen(true); });
    document.addEventListener("click", function (e) {
      var t = e.target instanceof Element ? e.target.closest("[data-chat-open]") : null;
      if (t) { e.preventDefault(); setOpen(true); }
    });
    window.addEventListener("pagehide", function () { if (controller) controller.abort(); });
    var wasOpen = restore();
    syncLauncher();
    if (wasOpen) setOpen(true, false, true);
    else render();
  }
})();
