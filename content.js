// content.js
// Corre (mundo aislado) en todas las paginas de Synapse y hace de "sensor y
// actuador" para background.js:
//
// - Cualquier pagina: detecta el aviso "La aplicacion se encuentra abierta en
//   otra ventana" y lo informa con latidos, para que el background verifique
//   que el estudio realmente se abra (y si no, recupere).
// - Lanzadera (/WebQuery/Index?winpass=true): envia latidos mientras espera
//   el traspaso al visor, para detectar si se quedo pegada.
// - Visor (/ImageViewer/layout): mide escala (devicePixelRatio) y tamano al
//   nacer y despues. Si cambian cuando Synapse ya inicializo, las mediciones
//   pueden quedar mal y el background decide recargar o avisar. Detecta
//   pantalla negra por perdida del contexto grafico (WebGL), imagenes
//   deformadas y errores HTTP. Bloquea el zoom accidental del navegador.
//   Si la pagina del visor queda desplazada (scroll), la devuelve a su lugar,
//   y si Synapse deja la imagen fuera de la ventana (o mucho mas chica) con
//   el visor quieto, le pide reacomodarla, como el boton de la extension.
// - Muestra los avisos de la extension (esquina inferior izquierda).
// - Pasa la opcion «liberar el registro del visor» a viewer-lock.js e informa
//   cuanto le queda al registro «Viewer» de Synapse (para reintentar a tiempo).

(() => {
  "use strict";
  // Una sola instancia viva por pagina. Al actualizar la extension, la
  // instancia anterior queda desconectada y se vuelve a inyectar esta.
  try {
    if (window.__pacsDmAlive && window.__pacsDmAlive()) return;
  } catch (e) { /* instancia anterior invalida */ }
  window.__pacsDmAlive = () => {
    try {
      return !!chrome.runtime.id;
    } catch (e) {
      return false;
    }
  };

  const isTop = window === window.top;
  const where = location.pathname + location.search + location.hash;
  const IS_VIEWER = /\/ImageViewer\/layout/i.test(where);
  const IS_LAUNCHER = /\/WebQuery\/Index/i.test(where) && /winpass=true/i.test(where);
  // En un iframe, el rol lo define la pagina principal (si es del mismo origen).
  let topWhere = where;
  if (!isTop) {
    try {
      const t = window.top.location;
      topWhere = t.pathname + t.search + t.hash;
    } catch (e) { /* frame de otro origen */ }
  }
  const TOP_VIEWER = /\/ImageViewer\/layout/i.test(topWhere);
  const TOP_LAUNCHER = /\/WebQuery\/Index/i.test(topWhere) && /winpass=true/i.test(topWhere);
  const WARNING_RE = /abierta en otra ventana|open in another window/i;
  const pageStart = Date.now();
  // Inicio real del documento (reloj absoluto), aunque el script se inyecte tarde.
  const docStart = Math.round(performance.timeOrigin || pageStart);

  const DEFAULTS = {
    blockPageResize: true,
    forceZoom100: true,
    showNotices: true,
    keepInPlace: true,
    followImages: true,
    releaseViewerLock: true,
  };
  let settings = Object.assign({}, DEFAULTS);

  function send(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch (e) {
      return Promise.resolve(null); // la extension se recargo
    }
  }

  // ===================================================================
  // Opciones
  // ===================================================================
  function pushConfig() {
    try {
      window.dispatchEvent(
        new CustomEvent("pacs-dm:config", {
          detail: JSON.stringify({
            allowResize: !settings.blockPageResize,
            releaseViewerLock: settings.releaseViewerLock !== false,
          }),
        })
      );
    } catch (e) { /* nada */ }
  }
  try {
    chrome.storage.local.get("settings").then(
      (r) => {
        settings = Object.assign({}, DEFAULTS, (r && r.settings) || {});
        pushConfig();
      },
      pushConfig
    );
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.settings) {
        settings = Object.assign({}, DEFAULTS, changes.settings.newValue || {});
        pushConfig();
      }
    });
  } catch (e) {
    pushConfig();
  }

  // ===================================================================
  // Avisos en pantalla
  // ===================================================================
  const notices = isTop ? createNotices() : null;

  function createNotices() {
    let host = null;
    let stack = null;
    const items = new Map();

    function ensure() {
      if (host && host.isConnected) return stack;
      const parent = document.body || document.documentElement;
      if (!parent) return null;
      host = document.createElement("pacs-dm-notices");
      host.setAttribute(
        "style",
        "all:initial!important;position:fixed!important;left:14px!important;bottom:14px!important;" +
          "z-index:2147483647!important;pointer-events:none!important;display:block!important;"
      );
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML =
        "<style>" +
        ".stack{display:flex;flex-direction:column;gap:8px;max-width:470px;" +
        "font:13px/1.4 'Segoe UI',system-ui,sans-serif}" +
        ".n{pointer-events:auto;display:flex;gap:10px;align-items:flex-start;background:rgba(22,24,28,.96);" +
        "color:#eef0f3;border-left:4px solid #60a5fa;border-radius:6px;padding:9px 10px 9px 12px;" +
        "box-shadow:0 4px 18px rgba(0,0,0,.5)}" +
        ".n.warn{border-left-color:#f59e0b}.n.error{border-left-color:#ef4444}" +
        ".body{flex:1;min-width:0}.t{font-weight:600;font-size:11px;letter-spacing:.04em;" +
        "text-transform:uppercase;color:#9aa4b2;margin-bottom:2px}" +
        ".msg{white-space:pre-line}.acts{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}" +
        "button{font:inherit;font-size:12px;cursor:pointer;border-radius:4px;padding:3px 10px;" +
        "border:1px solid #4b5563;background:#374151;color:#fff}button:hover{background:#4b5563}" +
        ".x{background:transparent;border:0;color:#9aa4b2;font-size:16px;line-height:1;padding:0 2px}" +
        ".x:hover{background:transparent;color:#fff}" +
        "</style><div class='stack'></div>";
      stack = root.querySelector(".stack");
      parent.appendChild(host);
      return stack;
    }

    function show(n) {
      if (!settings.showNotices && n.level !== "error") return;
      const s = ensure();
      if (!s) {
        setTimeout(() => show(n), 400);
        return;
      }
      const key = n.key || n.text;
      const prev = items.get(key);
      if (prev) prev.remove();

      const el = document.createElement("div");
      el.className = "n " + (n.level || "info");
      const body = document.createElement("div");
      body.className = "body";
      const title = document.createElement("div");
      title.className = "t";
      title.textContent = "PACS Dual Monitor";
      const msg = document.createElement("div");
      msg.className = "msg";
      msg.textContent = n.text;
      body.append(title, msg);

      const close = () => {
        el.remove();
        if (items.get(key) === el) items.delete(key);
      };
      if (n.actions && n.actions.length) {
        const acts = document.createElement("div");
        acts.className = "acts";
        for (const a of n.actions) {
          const b = document.createElement("button");
          b.textContent = a.label;
          b.addEventListener("click", () => {
            if (a.id === "copy-diag") copyDiagnostic();
            else send({ type: "pacs-dm:action", id: a.id });
            close();
          });
          acts.append(b);
        }
        body.append(acts);
      }
      const x = document.createElement("button");
      x.className = "x";
      x.title = "Cerrar";
      x.textContent = "×";
      x.addEventListener("click", close);
      el.append(body, x);

      items.set(key, el);
      s.append(el);
      while (s.children.length > 4) s.firstElementChild.remove();
      if (!n.sticky) setTimeout(close, n.ttl || (n.level === "info" ? 7000 : 15000));
    }

    // Copia el diagnostico (sin datos del paciente) para pegarlo en un
    // correo o en el chat de soporte.
    async function copyDiagnostic() {
      const text = await send({ type: "pacs-dm:diagnostic" });
      if (typeof text !== "string") return;
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch (e) {
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.setAttribute("style", "position:fixed;left:-9999px;top:0;opacity:0");
          (document.body || document.documentElement).appendChild(ta);
          ta.select();
          ok = document.execCommand("copy");
          ta.remove();
        } catch (err) { /* nada */ }
      }
      show({
        level: ok ? "info" : "warn",
        key: "copy-diag",
        text: ok
          ? "Diagnóstico copiado. Pégalo (Ctrl+V) en el mensaje de soporte."
          : "No pude copiar el diagnóstico aquí. Ábrelo en Opciones → «Copiar diagnóstico».",
        actions: ok ? [] : [{ id: "options", label: "Abrir Opciones" }],
      });
    }

    return { show };
  }

  // ===================================================================
  // Aviso "abierta en otra ventana" (todas las paginas y frames)
  // ===================================================================
  let hbTimer = null;
  let hbStart = 0;

  function warningVisible() {
    const b = document.body;
    if (!b) return false;
    // textContent es barato; innerText confirma que el texto esta visible.
    return WARNING_RE.test(b.textContent || "") && WARNING_RE.test(b.innerText || "");
  }

  function role() {
    return TOP_LAUNCHER ? "launcher" : TOP_VIEWER ? "viewer" : "other";
  }

  function startHeartbeat() {
    if (hbTimer) return;
    hbStart = Date.now();
    const beat = () => {
      hbTimer = null;
      if (Date.now() - hbStart > 90000) return;
      send({ type: "pacs-dm:heartbeat", role: role(), warning: warningVisible(), docStart });
      hbTimer = setTimeout(beat, 1500);
    };
    hbTimer = setTimeout(beat, 400);
  }

  // Se informa cada vez que el aviso APARECE (oculto -> visible). En la
  // worklist (pagina de larga vida) la vigilancia no vence; en el visor, que
  // cambia mucho su DOM, se limita a sus primeros 2 minutos.
  (function setupWarningDetector() {
    const lifetime = IS_VIEWER || IS_LAUNCHER ? 120000 : Infinity;
    const interval = IS_VIEWER ? 1500 : 300;
    let shown = false;
    let timer = null;
    let last = 0;
    const obs = new MutationObserver(schedule);

    function check() {
      timer = null;
      last = Date.now();
      if (Date.now() - pageStart > lifetime) {
        obs.disconnect();
        return;
      }
      const visible = warningVisible();
      if (visible === shown) return;
      shown = visible;
      if (!visible) return;
      const txt = (document.body && document.body.innerText) || "";
      const m = txt.match(/[^\n]*(abierta en otra ventana|open in another window)[^\n]*/i);
      send({
        type: "pacs-dm:warning",
        role: role(),
        frame: isTop ? "top" : "sub",
        docStart,
        sample: m ? m[0].trim().slice(0, 160) : "",
      });
      // Los latidos sirven para seguir el reintento de la lanzadera o del
      // visor; en la worklist no hacen falta.
      if (role() !== "other") startHeartbeat();
    }
    function schedule() {
      if (!timer) timer = setTimeout(check, Math.max(0, interval - (Date.now() - last)));
    }
    try {
      obs.observe(document, { childList: true, subtree: true, characterData: true });
    } catch (e) { /* nada */ }
    schedule();
  })();

  if (isTop && IS_LAUNCHER) startHeartbeat();

  // ===================================================================
  // Registro «Viewer» de Synapse (ver viewer-lock.js)
  // ===================================================================
  // Vigencia del registro segun Synapse: un visor esta "vivo" si renovo su
  // registro hace menos de 6 s (lo renueva cada 2,8 s).
  const VIEWER_ALIVE_MS = 6000;
  function viewerLockInfo() {
    const out = { exists: false, ageMs: null, aliveMs: VIEWER_ALIVE_MS };
    try {
      const ls = window.localStorage;
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (!k || !k.startsWith("dcm-cc-") || !k.endsWith("\tViewer")) continue;
        const t = Number(String(ls.getItem(k) || "").split("\t")[4]) || 0;
        const age = t ? Date.now() - t : null;
        out.exists = true;
        if (age != null && (out.ageMs == null || age < out.ageMs)) out.ageMs = age;
      }
    } catch (e) {
      out.error = true;
    }
    return out;
  }

  // El registro se libera al salir de la pagina (viewer-lock.js); se informa
  // al background solo para el registro de diagnostico.
  window.addEventListener("pacs-dm:lock", (e) => {
    try {
      const data = JSON.parse(e.detail);
      send({ type: "pacs-dm:lock-event", event: data, role: role(), frame: isTop ? "top" : "sub" });
    } catch (err) { /* nada */ }
  });

  // ===================================================================
  // Zoom accidental del navegador (Ctrl+rueda, Ctrl +/-) en el visor
  // ===================================================================
  const inViewer = TOP_VIEWER;
  let inputAt = 0;
  let inputSentAt = 0;
  let pointerDown = false; // boton del mouse apretado (arrastrando, midiendo...)
  let afterPointerUp = null; // reacomodo pendiente hasta soltar el mouse
  let pointerAt = 0; // ultimo clic (apretar/soltar); la rueda no cuenta
  // Cualquier uso del visor (tambien dentro de iframes) se informa al
  // background: con el visor en uso nunca se recarga solo, solo se avisa.
  function markInput(e) {
    if (!e.isTrusted) return;
    noteInput(e.type);
    // El uso dentro de un iframe tambien cuenta para la pagina principal.
    if (!isTop) {
      try {
        window.top.dispatchEvent(new CustomEvent("pacs-dm:frame-input", { detail: e.type }));
      } catch (err) { /* iframe de otro origen */ }
    }
  }
  function noteInput(type) {
    inputAt = Date.now();
    if (/^pointer/.test(type)) pointerAt = inputAt;
    reportInput();
    if (type === "pointerdown") pointerDown = true;
    else if (type === "pointerup" || type === "pointercancel") {
      pointerDown = false;
      if (afterPointerUp) {
        const run = afterPointerUp;
        afterPointerUp = null;
        setTimeout(run, 300);
      }
    }
  }
  // Al background, como maximo una vez por segundo (y una ultima al terminar):
  // asi distingue "otro programa mueve la ventana sin que hagas nada" de "algo
  // reacciona a lo que haces en el visor".
  let inputSendTimer = null;
  function reportInput() {
    const now = Date.now();
    if (now - inputSentAt >= 1000) {
      inputSentAt = now;
      send({ type: "pacs-dm:viewer-input" });
    } else if (!inputSendTimer) {
      inputSendTimer = setTimeout(() => {
        inputSendTimer = null;
        inputSentAt = Date.now();
        send({ type: "pacs-dm:viewer-input" });
      }, 1000 - (now - inputSentAt));
    }
  }
  if (inViewer) {
    window.addEventListener(
      "wheel",
      (e) => {
        markInput(e);
        // Synapse exige zoom 100%: Ctrl+rueda (o el pellizco del touchpad)
        // cambiaria el zoom de la pagina. preventDefault() solo evita el zoom
        // del navegador; los manejadores de Synapse siguen recibiendo el evento.
        if (settings.forceZoom100 && e.ctrlKey) e.preventDefault();
      },
      { capture: true, passive: false }
    );
    window.addEventListener(
      "keydown",
      (e) => {
        markInput(e);
        if (!settings.forceZoom100 || !(e.ctrlKey || e.metaKey) || e.altKey) return;
        if (["+", "-", "=", "_"].includes(e.key) || ["NumpadAdd", "NumpadSubtract"].includes(e.code)) {
          e.preventDefault();
        }
      },
      true
    );
    for (const type of ["pointerdown", "pointerup", "pointercancel"]) {
      window.addEventListener(type, markInput, { capture: true, passive: true });
    }
    window.addEventListener(
      "pointermove",
      (e) => {
        // Boton soltado sin que llegara "pointerup" (p.ej. fuera de la ventana).
        if (pointerDown && e.isTrusted && e.buttons === 0) markInput({ isTrusted: true, type: "pointerup" });
      },
      { capture: true, passive: true }
    );
    if (isTop) {
      window.addEventListener("pacs-dm:frame-input", (e) => noteInput(String(e.detail)));
      window.addEventListener("blur", () => {
        if (pointerDown) noteInput("pointercancel");
      });
    }
    window.addEventListener("mousemove", measureViewport, { capture: true, passive: true });
    watchWebgl();
    watchSeriesDrop();
  }

  // ===================================================================
  // Serie arrastrada desde la barra de miniaturas y soltada en el visor
  // ===================================================================
  // Al soltar una serie, Synapse reacomoda el visor pero se queda con la
  // posicion ANTERIOR de la imagen para traducir el mouse: la herramienta
  // (flecha, regla) queda corrida respecto de la punta del mouse, la misma
  // distancia en toda la imagen, hasta que algo le avisa un "resize" (como el
  // boton de la extension). Aqui se detecta ese arrastre (empieza fuera de las
  // imagenes grandes -p.ej. en una miniatura- y termina sobre una) y se le pide
  // a Synapse recalcular en cuanto termina de acomodarse.
  function topPoint(e) {
    let x = e.clientX;
    let y = e.clientY;
    let w = window;
    try {
      while (w !== w.top) {
        const fe = w.frameElement;
        if (!fe) return null;
        const r = fe.getBoundingClientRect();
        x += r.left + fe.clientLeft;
        y += r.top + fe.clientTop;
        w = w.parent;
      }
    } catch (err) {
      return null;
    }
    return { x, y };
  }
  // Canvas/imagenes grandes (las del visor, no las miniaturas), en
  // coordenadas de la pagina principal.
  function bigMediaRects() {
    const out = [];
    let top;
    try {
      top = window.top;
      void top.document;
    } catch (e) {
      return out;
    }
    const min = 0.01 * top.innerWidth * top.innerHeight;
    const scan = (doc, ox, oy, depth) => {
      for (const el of doc.querySelectorAll("canvas, img, video")) {
        const q = el.getBoundingClientRect();
        if (q.width * q.height < min) continue;
        out.push({ l: q.left + ox, t: q.top + oy, r: q.right + ox, b: q.bottom + oy });
      }
      if (depth > 3) return;
      for (const f of doc.querySelectorAll("iframe")) {
        let inner = null;
        try {
          inner = f.contentDocument;
        } catch (e) { /* otro origen */ }
        if (!inner) continue;
        const fr = f.getBoundingClientRect();
        scan(inner, fr.left + ox + f.clientLeft, fr.top + oy + f.clientTop, depth + 1);
      }
    };
    try {
      scan(top.document, 0, 0, 0);
    } catch (e) { /* nada */ }
    return out;
  }
  const insideAny = (p, rects) => !!p && rects.some((r) => p.x >= r.l && p.x <= r.r && p.y >= r.t && p.y <= r.b);
  const isMedia = (el) => !!el && /^(CANVAS|IMG|VIDEO)$/.test(el.tagName || "");

  function watchSeriesDrop() {
    let start = null;
    window.addEventListener(
      "pointerdown",
      (e) => {
        start = null;
        if (!e.isTrusted || e.button !== 0) return;
        try {
          const top = window.top;
          const min = 0.01 * top.innerWidth * top.innerHeight;
          const t = e.target;
          let small = false;
          if (isMedia(t)) {
            const r = t.getBoundingClientRect();
            small = r.width * r.height < min; // una miniatura
          }
          const p = topPoint(e);
          const onImage = !small && insideAny(p, bigMediaRects());
          start = { p, sx: e.screenX, sy: e.screenY, onImage };
        } catch (err) { /* nada */ }
      },
      { capture: true, passive: true }
    );
    window.addEventListener(
      "pointerup",
      (e) => {
        const s = start;
        start = null;
        if (!e.isTrusted || !s || s.onImage) return; // medir, mover, ventanear: no
        const p = topPoint(e);
        // Un clic no es un arrastre (distancia en la pagina principal; si no
        // se puede calcular, en la pantalla).
        const moved = p && s.p ? Math.hypot(p.x - s.p.x, p.y - s.p.y) : Math.hypot(e.screenX - s.sx, e.screenY - s.sy);
        if (moved < 24) return;
        if (insideAny(p, bigMediaRects())) seriesDropped("arrastre");
      },
      { capture: true, passive: true }
    );
    // Arrastre nativo del navegador (si Synapse lo usa): llega "drop".
    window.addEventListener(
      "drop",
      (e) => {
        if (e.isTrusted && insideAny(topPoint(e), bigMediaRects())) seriesDropped("drop");
      },
      true
    );
  }
  function seriesDropped(how) {
    if (isTop) {
      if (viewer) viewer.afterSeriesDrop(how);
      return;
    }
    try {
      window.top.dispatchEvent(new CustomEvent("pacs-dm:frame-drop", { detail: how }));
    } catch (err) { /* iframe de otro origen */ }
  }

  // Donde quedo DE VERDAD el area de la pagina del visor en la pantalla. Un
  // movimiento real del mouse trae ambas coordenadas: screenX - clientX es el
  // borde izquierdo del area en la pantalla (y lo mismo arriba). El
  // background lo compara con la pantalla y corrige si el visor se pasa del
  // borde (p.ej. hacia abajo).
  let vpKey = "";
  let vpAt = 0;
  function measureViewport(e) {
    if (!e.isTrusted) return;
    const now = Date.now();
    if (now - vpAt < 1500) return;
    const r = viewportInScreen(e);
    // Descarta eventos con coordenadas incoherentes (p.ej. el que Chrome
    // genera cuando la ventana aparece o se mueve bajo el puntero) sin gastar
    // el turno: el area de la pagina tiene que estar dentro de la ventana.
    const top = window.top;
    if (
      !r ||
      r.left < top.screenX - 2 ||
      r.left > top.screenX + 60 ||
      r.top < top.screenY - 2 ||
      r.top > top.screenY + 300
    ) {
      return;
    }
    vpAt = now;
    const key = [r.left, r.top, r.width, r.height].join(",");
    if (key === vpKey) return;
    vpKey = key;
    send({ type: "pacs-dm:viewport", rect: r, dpr: window.devicePixelRatio, hasInput: inputAt > 0 });
  }

  // Area de la pagina principal en coordenadas de pantalla. Si el evento llega
  // a un iframe (del mismo origen), se suma la posicion de cada iframe.
  function viewportInScreen(e) {
    let x = e.screenX - e.clientX;
    let y = e.screenY - e.clientY;
    let w = window;
    try {
      while (w !== w.top) {
        const fe = w.frameElement;
        if (!fe) return null; // iframe de otro origen
        const parent = w.parent;
        const rect = fe.getBoundingClientRect();
        const cs = parent.getComputedStyle(fe);
        x -= rect.left + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
        y -= rect.top + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0);
        w = parent;
      }
      return { left: Math.round(x), top: Math.round(y), width: w.innerWidth, height: w.innerHeight };
    } catch (err) {
      return null;
    }
  }

  // Pantalla negra: el visor perdio el contexto grafico y no lo recupero
  // (en cualquier frame del visor).
  function watchWebgl() {
    const lost = new Map();
    document.addEventListener(
      "webglcontextlost",
      (e) => {
        const c = e.target;
        if (!(c instanceof HTMLCanvasElement)) return;
        clearTimeout(lost.get(c));
        lost.set(
          c,
          setTimeout(() => {
            lost.delete(c);
            if (!c.isConnected) return;
            const r = c.getBoundingClientRect();
            if (r.width * r.height < 0.1 * window.innerWidth * window.innerHeight) return; // miniatura
            send({
              type: "pacs-dm:viewer-health",
              issue: "webgl-lost",
              hasInput: inputAt > 0,
              size: [Math.round(r.width), Math.round(r.height)],
            });
          }, 2500)
        );
      },
      true
    );
    document.addEventListener(
      "webglcontextrestored",
      (e) => {
        clearTimeout(lost.get(e.target));
        lost.delete(e.target);
      },
      true
    );
  }

  // Estadisticas del page-guard (mundo MAIN) para el diagnostico: llamadas
  // bloqueadas, avisos de tamano real y que medidas de pantalla lee Synapse.
  let pageStats = null;
  if (isTop && IS_VIEWER) {
    window.addEventListener("pacs-dm:stats", (e) => {
      try {
        pageStats = JSON.parse(e.detail);
      } catch (err) { /* nada */ }
    });
  }
  function readPageStats() {
    try {
      window.dispatchEvent(new CustomEvent("pacs-dm:stats-request")); // responde en el acto
    } catch (e) { /* nada */ }
    return pageStats;
  }

  // ===================================================================
  // Visor: geometria, salud y actividad
  // ===================================================================
  const viewer = isTop && IS_VIEWER ? setupViewer() : null;

  function setupViewer() {
    const r3 = (n) => Math.round(n * 1000) / 1000;
    const snap = () => ({
      t: Date.now() - pageStart,
      dpr: r3(window.devicePixelRatio),
      iw: window.innerWidth,
      ih: window.innerHeight,
      ow: window.outerWidth,
      oh: window.outerHeight,
      sx: window.screenX,
      sy: window.screenY,
      sw: screen.width,
      sh: screen.height,
    });
    const start = snap();
    // Si el script se inyecto con la pagina ya cargada (tras actualizar la
    // extension), el visor ya inicio: los cambios desde ahora son "despues".
    let dcl = document.readyState !== "loading" ? start : null;
    let load = document.readyState === "complete" ? start : null;
    let last = start;
    const changes = [];
    let blockedCalls = 0;
    let reportTimer = null;
    // Actividad con marcas de tiempo: permite saber si llego un estudio
    // despues de un instante dado, sin carreras con la entrega.
    const activity = { docStartedAt: docStart, titleChangedAt: 0, hrefChangedAt: 0, mutations: 0, recent: [] };
    let lastTitle = document.title;
    let lastHref = location.href;
    function watchIdentity() {
      if (document.title !== lastTitle) {
        lastTitle = document.title;
        activity.titleChangedAt = Date.now();
      }
      if (location.href !== lastHref) {
        lastHref = location.href;
        activity.hrefChangedAt = Date.now();
      }
    }

    const phase = () => (load ? "after-load" : dcl ? "after-dcl" : "before-dcl");

    function check() {
      const cur = snap();
      let changed = false;
      if (Math.abs(cur.dpr - last.dpr) > 0.001) {
        changes.push({ t: cur.t, kind: "dpr", from: last.dpr, to: cur.dpr, phase: phase() });
        changed = true;
      }
      if (cur.iw !== last.iw || cur.ih !== last.ih) {
        changes.push({ t: cur.t, kind: "size", from: [last.iw, last.ih], to: [cur.iw, cur.ih], phase: phase() });
        changed = true;
      }
      if (cur.sx !== last.sx || cur.sy !== last.sy) {
        changes.push({ t: cur.t, kind: "pos", from: [last.sx, last.sy], to: [cur.sx, cur.sy], phase: phase() });
        changed = true;
      }
      if (changes.length > 40) changes.splice(0, changes.length - 40);
      last = cur;
      if (changed) scheduleReport(1500);
    }

    window.addEventListener("resize", check, true);

    // La pagina del visor no debe quedar desplazada (scroll): si se corre (p.ej.
    // Chrome la desplaza para mostrar un control enfocado), TODA la imagen
    // queda corrida respecto de la pantalla. Se pide a Synapse reacomodar el
    // layout (como el boton de la extension) y, si sigue corrida, vuelve al
    // origen. Si algo la sigue desplazando, se deja de corregir por un rato.
    let scrollTimer = null;
    let scrollFixes = [];
    let scrollPausedUntil = 0;
    window.addEventListener(
      "scroll",
      () => {
        if (scrollTimer || !settings.keepInPlace) return;
        scrollTimer = setTimeout(fixScroll, 250);
      },
      { passive: true }
    );
    function fixScroll() {
      scrollTimer = null;
      const from = [window.scrollX, window.scrollY];
      const now = Date.now();
      if ((!from[0] && !from[1]) || now < scrollPausedUntil) return;
      scrollFixes = scrollFixes.filter((t) => now - t < 10000);
      if (scrollFixes.length >= 5) {
        scrollPausedUntil = now + 60000;
        send({ type: "pacs-dm:scroll-fix", from, gaveUp: true });
        return;
      }
      scrollFixes.push(now);
      relayout("scroll");
      setTimeout(() => {
        if (window.scrollX || window.scrollY) window.scrollTo({ left: 0, top: 0, behavior: "instant" });
        send({ type: "pacs-dm:scroll-fix", from });
      }, 350);
    }

    (function watchDpr() {
      try {
        matchMedia("(resolution: " + window.devicePixelRatio + "dppx)").addEventListener(
          "change",
          () => {
            check();
            watchDpr();
          },
          { once: true }
        );
      } catch (e) { /* nada */ }
    })();
    // Mover la ventana sin cambiar su tamano no dispara eventos: sondeo liviano.
    let polls = 0;
    (function poll() {
      check();
      watchIdentity();
      polls++;
      setTimeout(poll, polls < 60 ? 1000 : 5000);
    })();

    document.addEventListener(
      "DOMContentLoaded",
      () => {
        dcl = snap();
        checkHttpStatus();
        send({ type: "pacs-dm:viewer-start", start, dcl });
      },
      { once: true }
    );
    window.addEventListener(
      "load",
      () => {
        load = snap();
        scheduleReport(1500);
      },
      { once: true }
    );
    if (dcl) checkHttpStatus();
    // Si "load" nunca llega (recurso colgado), informar igual.
    setTimeout(() => {
      if (!load) scheduleReport(0, true);
    }, 20000);

    // Actividad (sirve para saber si un estudio llego a este visor).
    try {
      new PerformanceObserver((list) => {
        const now = Date.now();
        for (const e of list.getEntries()) activity.recent.push([now, e.transferSize || 0]);
        if (activity.recent.length > 150) activity.recent.splice(0, activity.recent.length - 150);
      }).observe({ type: "resource" });
    } catch (e) { /* nada */ }
    try {
      new MutationObserver((m) => {
        activity.mutations += m.length;
        watchIdentity();
      }).observe(document, { childList: true, subtree: true, characterData: true });
    } catch (e) { /* nada */ }

    function checkHttpStatus() {
      try {
        const nav = performance.getEntriesByType("navigation")[0];
        const status = nav && nav.responseStatus;
        if (status && status >= 400) {
          send({ type: "pacs-dm:viewer-health", issue: "http-error", status, hasInput: inputAt > 0 });
        }
      } catch (e) { /* nada */ }
    }

    // Canvas/imagenes grandes cuyo contenido se muestra estirado (relacion de
    // aspecto distinta a la de su caja): imagen deformada = medicion erronea.
    function mediaInfo() {
      const vp = window.innerWidth * window.innerHeight;
      const out = { canvases: 0, big: 0, zero: 0, distorted: 0 };
      const items = Array.from(document.querySelectorAll("canvas, img"));
      for (const f of document.querySelectorAll("iframe")) {
        try {
          if (f.contentDocument) items.push(...f.contentDocument.querySelectorAll("canvas, img"));
        } catch (e) { /* otro origen */ }
      }
      for (const el of items) {
        const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
        if (el.tagName === "CANVAS") out.canvases++;
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 0.05 * vp || r.width < 2 || r.height < 2) continue;
        const cs = view.getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
        const w = el.tagName === "CANVAS" ? el.width : el.naturalWidth;
        const h = el.tagName === "CANVAS" ? el.height : el.naturalHeight;
        out.big++;
        if (!w || !h) {
          if (el.tagName === "CANVAS") out.zero++;
          continue;
        }
        if (cs.objectFit && cs.objectFit !== "fill") continue;
        if (Math.abs(w / h / (r.width / r.height) - 1) > 0.02) out.distorted++;
      }
      return out;
    }

    function report() {
      return {
        start,
        dcl,
        load,
        now: snap(),
        changes: changes.slice(-12),
        dprChanged: changes.some((c) => c.kind === "dpr"),
        // Riesgo para las mediciones: la escala ACTUAL es distinta de la que
        // tenia el visor al iniciar. Un cambio pasajero que volvio a su valor
        // (p.ej. la ventana se movio y el mantenedor la devolvio) no cuenta.
        dprChangedAfterDcl: !!dcl && Math.abs(window.devicePixelRatio - dcl.dpr) > 0.001,
        sizeChangedAfterDcl: changes.some((c) => c.kind === "size" && c.phase !== "before-dcl"),
        hasInput: inputAt > 0,
        blockedCalls,
        media: mediaInfo(),
        area: publicArea(imageArea()),
        relayouts,
        page: readPageStats(),
        visibility: document.visibilityState,
      };
    }

    function scheduleReport(ms, force) {
      clearTimeout(reportTimer);
      reportTimer = setTimeout(() => {
        if (!load && !force) return; // se informa al cargar
        send({ type: "pacs-dm:viewer-report", report: report() });
      }, ms);
    }

    // Reacomodos pedidos, por motivo (para el diagnostico).
    const relayouts = {};
    function relayout(why) {
      why = why || "extension";
      const manual = why === "boton";
      // Nunca a mitad de un arrastre o una medicion: se hace al soltar.
      if (!manual && pointerDown) {
        afterPointerUp = () => relayout(why);
        return;
      }
      relayouts[why] = (relayouts[why] || 0) + 1;
      // Pide a Synapse recalcular su layout con el tamano actual.
      const fire = () => {
        try {
          window.dispatchEvent(new Event("resize"));
        } catch (e) { /* nada */ }
      };
      // Cada aviso hace que Synapse se redibuje (y puede cancelar una
      // seleccion o una medicion a medio poner): uno solo, salvo el boton y
      // tras soltar una serie (ahi se imita exactamente al boton, que es lo
      // que corrige el desfase del mouse).
      fire();
      if (manual || why === "serie") setTimeout(fire, 300);
      // El boton poco despues de soltar una serie = el reacomodo automatico
      // no bastó (para el diagnostico).
      if (manual && drop.lastAt && Date.now() - drop.lastAt < 120000) {
        send({ type: "pacs-dm:series-drop", event: "button-after", secs: Math.round((Date.now() - drop.lastAt) / 100) / 10, fixed: drop.lastFixed });
      }
      scheduleReport(1500, true);
      // Lo que Synapse deje tras este aviso (cuando se calme) es lo correcto:
      // el seguidor de imagenes lo toma como base.
      lay.pending = { at: Date.now(), auto: false };
      if (manual) {
        lay.recent = [];
        lay.pausedUntil = 0;
      }
    }

    // ---------------------------------------------------------------
    // Las imagenes dentro de la ventana. Al poner una imagen nueva, Synapse a
    // veces deja el AREA de imagenes con otro tamano (p.ej. 10 px mas corta
    // abajo) y solo la corrige con el aviso "resize" que manda el boton. Ese
    // aviso hace que Synapse se redibuje, lo que cancela una seleccion o una
    // medicion a medio poner, asi que se manda solo cuando hace falta:
    // - solo si cambio el BORDE EXTERIOR del area de imagenes (lo que se
    //   desfasa); los cambios de adentro (seleccionar, cambiar de estudio
    //   previo, una medicion) nunca lo disparan;
    // - solo con Synapse quieto (0,7 s sin cambios) y sin que estes usando el
    //   visor: ni arrastrando ni haciendo clics, rueda o teclas en los ultimos
    //   1,5 s (mover el mouse no cuenta);
    // - como maximo uno cada 3 s.
    // Si tras el aviso el borde no cambia, ya estaba bien y no se insiste.
    // ---------------------------------------------------------------
    const lay = { good: null, lastSig: "", lastChangeAt: 0, pending: null, autoAt: 0, recent: [], pausedUntil: 0 };

    // ---------------------------------------------------------------
    // Tras soltar una serie: esperar a que Synapse termine de acomodarla y
    // pedirle recalcular (como el boton). Sin esto, la herramienta queda
    // corrida respecto del mouse hasta apretar el boton.
    // - Si el visor cambia (aparece la serie): 0,4 s despues del ultimo cambio.
    // - Si no cambia nada visible: igual, 0,9 s despues de soltar.
    // - Nunca con el mouse apretado (midiendo, arrastrando) ni con un clic en
    //   los ultimos 0,6 s; la rueda (cambiar de corte) no lo retrasa.
    // - Si sigues haciendo clics sin pausa, a los 8 s se hace igual al soltar.
    // ---------------------------------------------------------------
    const drop = { armed: null, timer: null, lastAt: 0, lastFixed: false, count: 0 };
    function afterSeriesDrop(how) {
      drop.lastAt = Date.now();
      drop.lastFixed = false;
      drop.count++;
      if (!settings.keepInPlace || settings.followImages === false) return;
      drop.armed = { at: Date.now(), how, sig: fastLayout().sig, changedAt: 0, changes: 0 };
      if (!drop.timer) drop.timer = setInterval(dropTick, 100);
    }
    function dropTick() {
      const a = drop.armed;
      if (!a) {
        clearInterval(drop.timer);
        drop.timer = null;
        return;
      }
      const now = Date.now();
      const age = now - a.at;
      const sig = fastLayout().sig;
      if (sig !== a.sig) {
        a.sig = sig;
        a.changedAt = now;
        a.changes++;
        if (age < 8000) return;
      }
      if (pointerDown) return;
      const clickQuiet = now - pointerAt >= 600;
      const ready = a.changedAt ? now - a.changedAt >= 400 && clickQuiet : age >= 900 && clickQuiet;
      if (!ready && age < 8000) return;
      drop.armed = null;
      drop.lastFixed = true;
      relayout("serie");
      send({ type: "pacs-dm:series-drop", event: "fixed", how: a.how, waitMs: age, changed: a.changes > 0 });
    }
    if (isTop) window.addEventListener("pacs-dm:frame-drop", (e) => afterSeriesDrop(String(e.detail || "iframe")));

    function imageArea() {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (!vw || !vh) return null;
      const minArea = 0.01 * vw * vh;
      const close = (a, b) => Math.abs(a - b) <= 2;
      // Contenedores del tamano de la ventana (html, body, raiz de la app):
      // que recorten en el borde de la ventana es justamente el problema.
      const windowSized = (b) => close(b.l, 0) && close(b.t, 0) && close(b.r, vw) && close(b.b, vh);
      const cut = (b, c) => {
        const r = { l: Math.max(b.l, c.l), t: Math.max(b.t, c.t), r: Math.min(b.r, c.r), b: Math.min(b.b, c.b) };
        return r.r - r.l < 2 || r.b - r.t < 2 ? null : r;
      };
      let u = null;
      let n = 0;
      const rects = [];
      const scan = (doc, offX, offY, clip, depth) => {
        const view = doc.defaultView;
        for (const el of doc.querySelectorAll("canvas, img, video")) {
          const r = el.getBoundingClientRect();
          if (r.width * r.height < minArea) continue;
          const cs = view.getComputedStyle(el);
          if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
          let b = { l: r.left + offX, t: r.top + offY, r: r.right + offX, b: r.bottom + offY };
          if (clip) b = cut(b, clip);
          for (let a = el.parentElement; a && b && a !== doc.body && a !== doc.documentElement; a = a.parentElement) {
            const acs = view.getComputedStyle(a);
            const ox = acs.overflowX !== "visible";
            const oy = acs.overflowY !== "visible";
            if (!ox && !oy) continue;
            const ar = a.getBoundingClientRect();
            const A = { l: ar.left + offX, t: ar.top + offY, r: ar.right + offX, b: ar.bottom + offY };
            if (windowSized(A)) continue;
            b = cut(b, { l: ox ? A.l : -Infinity, t: oy ? A.t : -Infinity, r: ox ? A.r : Infinity, b: oy ? A.b : Infinity });
          }
          if (!b) continue;
          n++;
          rects.push([b.l, b.t, b.r, b.b].map(Math.round).join(","));
          u = u ? { l: Math.min(u.l, b.l), t: Math.min(u.t, b.t), r: Math.max(u.r, b.r), b: Math.max(u.b, b.b) } : b;
        }
        if (depth > 3) return;
        for (const f of doc.querySelectorAll("iframe")) {
          let inner = null;
          try {
            inner = f.contentDocument;
          } catch (e) { /* otro origen */ }
          if (!inner) continue;
          const fr = f.getBoundingClientRect();
          const fcs = view.getComputedStyle(f);
          const F = { l: fr.left + offX, t: fr.top + offY, r: fr.right + offX, b: fr.bottom + offY };
          const c = windowSized(F) ? clip : clip ? cut(F, clip) : F;
          if (clip && !c) continue;
          scan(
            inner,
            F.l + (parseFloat(fcs.borderLeftWidth) || 0) + (parseFloat(fcs.paddingLeft) || 0),
            F.t + (parseFloat(fcs.borderTopWidth) || 0) + (parseFloat(fcs.paddingTop) || 0),
            c,
            depth + 1
          );
        }
      };
      try {
        scan(document, 0, 0, null, 0);
      } catch (e) {
        return null;
      }
      if (!u) return null;
      const sig = vw + "x" + vh + ":" + rects.sort().join(";");
      return { l: Math.round(u.l), t: Math.round(u.t), r: Math.round(u.r), b: Math.round(u.b), n, vw, vh, sig };
    }

    // Firma corta (para el diagnostico).
    function shortHash(text) {
      let h = 0;
      for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
      return (h >>> 0).toString(16);
    }
    const publicArea = (u) => (u ? { l: u.l, t: u.t, r: u.r, b: u.b, n: u.n, vw: u.vw, vh: u.vh, firma: shortHash(u.sig) } : null);

    function areaProblem(u) {
      const sides = [];
      if (u.l < -2) sides.push("izquierda");
      if (u.t < -2) sides.push("arriba");
      if (u.r > u.vw + 2) sides.push("derecha");
      if (u.b > u.vh + 2) sides.push("abajo");
      if (sides.length) return { kind: "fuera", sides };
      return null;
    }

    // Donde estan las imagenes, barato (solo posiciones y tamanos; se mide 4
    // veces por segundo): la firma de todas y el borde exterior del conjunto.
    function fastLayout() {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const min = 0.01 * vw * vh;
      const out = [];
      let l = Infinity;
      let t = Infinity;
      let r = -Infinity;
      let b = -Infinity;
      const scan = (doc, ox, oy, depth) => {
        for (const el of doc.querySelectorAll("canvas, img, video")) {
          const q = el.getBoundingClientRect();
          if (q.width * q.height < min) continue;
          const x = [q.left + ox, q.top + oy, q.right + ox, q.bottom + oy].map(Math.round);
          out.push(x.join(","));
          l = Math.min(l, x[0]);
          t = Math.min(t, x[1]);
          r = Math.max(r, x[2]);
          b = Math.max(b, x[3]);
        }
        if (depth > 3) return;
        for (const f of doc.querySelectorAll("iframe")) {
          let inner = null;
          try {
            inner = f.contentDocument;
          } catch (e) { /* otro origen */ }
          if (!inner) continue;
          const fr = f.getBoundingClientRect();
          scan(inner, fr.left + ox + f.clientLeft, fr.top + oy + f.clientTop, depth + 1);
        }
      };
      try {
        scan(document, 0, 0, 0);
      } catch (e) {
        return { sig: "", ext: "" };
      }
      if (!out.length) return { sig: "", ext: "" };
      return { sig: out.sort().join(";"), ext: [l, t, r, b, vw, vh].join(",") };
    }

    function followLayout() {
      if (!settings.keepInPlace || settings.followImages === false || document.visibilityState !== "visible") return;
      const now = Date.now();
      const cur = fastLayout();
      if (cur.sig !== lay.lastSig) {
        lay.lastSig = cur.sig;
        lay.lastChangeAt = now;
      }
      const quietFor = now - lay.lastChangeAt;
      // Tras un aviso: lo que quede cuando Synapse se calme es lo correcto.
      if (lay.pending) {
        if (quietFor < 1000 && now - lay.pending.at < 3000) return;
        if (lay.pending.auto && cur.ext && cur.ext !== lay.pending.ext) {
          send({ type: "pacs-dm:area-fix", result: "fixed", from: lay.pending.u, to: publicArea(imageArea()) });
        }
        lay.pending = null;
        lay.good = cur.ext || null;
        return;
      }
      if (!cur.ext) return; // sin imagenes (cargando)
      if (lay.good === null) {
        if (quietFor >= 1000) lay.good = cur.ext;
        return;
      }
      if (cur.ext === lay.good) return; // cambios de adentro: no se toca
      // Cambio el borde exterior: esperar a que Synapse termine y a que no
      // estes usando el visor.
      if (quietFor < 700 || pointerDown || now - inputAt < 1500) return;
      if (now < lay.pausedUntil || now - lay.autoAt < 3000) return;
      lay.recent = lay.recent.filter((x) => now - x < 60000);
      if (lay.recent.length >= 8) {
        // Cambia una y otra vez: se deja de insistir un minuto.
        lay.recent = [];
        lay.pausedUntil = now + 60000;
        lay.good = cur.ext;
        send({ type: "pacs-dm:area-fix", result: "gave-up", from: publicArea(imageArea()) });
        return;
      }
      lay.recent.push(now);
      lay.autoAt = now;
      const before = publicArea(imageArea());
      relayout("imagen");
      if (lay.pending) Object.assign(lay.pending, { auto: true, ext: cur.ext, u: before });
    }
    setInterval(followLayout, 250);
    // Cada 3 s el background confirma que la ventana sigue donde la dejo el
    // boton (por si Chrome no aviso de algun cambio).
    setInterval(() => {
      if (document.visibilityState === "visible" && settings.keepInPlace) send({ type: "pacs-dm:viewer-tick" });
    }, 3000);

    // Estado actual (para el diagnostico del boton): solo medidas.
    function layout() {
      const u = imageArea();
      return {
        ventana: { x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight },
        pagina: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio, scroll: [window.scrollX, window.scrollY] },
        imagen: publicArea(u),
        problema: u ? areaProblem(u) : null,
      };
    }

    return {
      relayout,
      report,
      layout,
      afterSeriesDrop,
      onBlockedCall() {
        blockedCalls++;
      },
      activity() {
        watchIdentity();
        return Object.assign({ inputAt, visibility: document.visibilityState }, activity, {
          recent: activity.recent.slice(-60),
        });
      },
    };
  }

  // Eventos del page-guard (mundo MAIN): llamadas bloqueadas, alert(), errores.
  if (isTop && (IS_VIEWER || IS_LAUNCHER)) {
    window.addEventListener("pacs-dm:page", (e) => {
      let data;
      try {
        data = JSON.parse(e.detail);
      } catch (err) {
        return;
      }
      if (data.type === "window-call" && data.blocked && viewer) viewer.onBlockedCall();
      data.sinceInput = inputAt ? Date.now() - inputAt : null;
      send({ type: "pacs-dm:page-event", event: data });
    });
  }

  // ===================================================================
  // Mensajes del background
  // ===================================================================
  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg.type !== "string") return;
      switch (msg.type) {
        case "pacs-dm:notice":
          if (notices) notices.show(msg);
          sendResponse({ ok: true });
          return;
        case "pacs-dm:get-activity":
          sendResponse(viewer ? viewer.activity() : { docStartedAt: docStart, inputAt, visibility: document.visibilityState });
          return;
        case "pacs-dm:get-report":
          sendResponse(viewer ? viewer.report() : null);
          return;
        case "pacs-dm:relayout":
          if (viewer) viewer.relayout(msg.manual ? "boton" : String(msg.why || "extension"));
          sendResponse({ ok: true });
          return;
        case "pacs-dm:get-layout":
          sendResponse(viewer ? viewer.layout() : null);
          return;
        case "pacs-dm:get-viewer-lock":
          sendResponse(viewerLockInfo());
          return;
        default:
          return;
      }
    });
  } catch (e) { /* extension recargada */ }
})();
