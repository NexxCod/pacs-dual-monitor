// Synapse simulado para las pruebas E2E (HTTPS en 127.0.0.1).
//
// - /Synapse/Web            worklist; window.openStudy(id, modo, extra)
// - /WebQuery/Index?winpass lanzadera: si hay un visor vivo (candado en
//                           localStorage) muestra "La aplicacion se encuentra
//                           abierta en otra ventana" y le pasa el estudio por
//                           BroadcastChannel; si no, navega al visor.
// - /ImageViewer/layout     visor: canvas dimensionado UNA vez al iniciar
//                           (como un visor que calibra al abrir el estudio),
//                           latido del candado, recibe estudios, "restaura"
//                           su posicion con resizeTo/moveTo tras cargar.
//   flags: zombie (no recibe estudios), webgl (canvas WebGL), goodResize,
//   tall (pagina desplazable), iframe, selfWarn, status,
//   layoutBug=restore: como Synapse real, tras su resizeTo acomoda la imagen
//     para el tamano que PIDIO y solo la corrige con un evento resize;
//     window.changeImage() lo repite (al cambiar imagenes).
//   resizeLoop: en cada resize vuelve a pedir resizeTo (bucle).
//   layoutBug=short: window.changeImage() deja la imagen 10 px mas corta
//     (como el Synapse real al poner una imagen nueva); un resize la corrige.
//   layoutBug=inner: hay un segundo visor (40% x 40%) y changeImage() lo deja
//     10 px mas corto sin cambiar el contorno total de las imagenes.
//   layoutBug=render: window.changeImage() deja la imagen 40 px fuera de la
//     ventana (abajo) sin pedir cambio de tamano; window.togglePanel() abre un
//     panel (imagen mas chica a proposito, tambien tras un resize).
//   dcm: como el Synapse real, el visor se anota en localStorage como «Viewer»
//     ("dcm-cc-<tab>2<tab>_Default<tab>Viewer" = identidad + hora), renueva la
//     hora cada 2,8 s y al salir NO borra la anotacion (solo detiene el
//     latido); la lanzadera da el visor por vivo si la hora tiene < 6 s.
//     window.openInSynapse(id, extra) en la worklist abre el estudio en la
//     ventana llamada "Synapse" (como el boton A del CWM: misma ventana).
//   thumbs=moved|hidden: barra de miniaturas arriba y la imagen debajo. Como
//     el Synapse real, traduce el mouse con la posicion de la imagen que
//     guardo en el ultimo "resize". Al arrastrar una miniatura y soltarla
//     sobre la imagen: "moved" achica la barra (la imagen sube 40 px) y
//     "hidden" se queda con una posicion 25 px corrida sin cambio visible.
//     window.__viewer.mouseError() = desfase actual (px) entre el mouse y la
//     herramienta; un resize lo corrige.
// - /img                    datos de imagen (20 KB).

const https = require("node:https");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function makeCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pacs-cert-"));
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
    "-keyout", key, "-out", cert, "-subj", "/CN=sjdpacs.synapsetimed.cl",
  ], { stdio: "ignore" });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

const WORKLIST = `<!doctype html><html><head><meta charset="utf-8"><title>Worklist</title></head>
<body style="font:14px sans-serif">
<h1>Worklist simulada</h1>
<button onclick="openStudy('X1','popup')">Abrir estudio X1</button>
<script>
window.openStudy = function (id, mode, extra) {
  var url = '/WebQuery/Index?winpass=true&study=' + encodeURIComponent(id) + (extra ? '&' + extra : '');
  if (mode === 'tab') return !!window.open(url, '_blank');
  return !!window.open(url, 'SynapseLauncher_' + id + '_' + Date.now(), 'width=900,height=700,left=120,top=120');
};
// Boton A del CWM: siempre la misma ventana, llamada "Synapse".
window.openInSynapse = function (id, extra) {
  var url = '/WebQuery/Index?winpass=true&study=' + encodeURIComponent(id) + (extra ? '&' + extra : '');
  return !!window.open(url, 'Synapse', 'width=900,height=700,left=120,top=120');
};
</script></body></html>`;

const LAUNCHER = `<!doctype html><html><head><meta charset="utf-8"><title>Synapse</title>
<style>html,body{margin:0;height:100%;background:#000;color:#ddd;font:16px sans-serif}</style></head>
<body><script>
(function () {
  var params = new URLSearchParams(location.search);
  var study = params.get('study');
  var lock = null;
  try { lock = JSON.parse(localStorage.getItem('synapseViewerLock') || 'null'); } catch (e) {}
  var alive = !!lock && Date.now() - lock.ts < 2500;
  if (params.has('dcm')) {
    var v = localStorage.getItem('dcm-cc-\t2\t_Default\tViewer');
    alive = !!v && Date.now() - Number(v.split('\t')[4]) < 6000;
  }
  window.__launcher = { alive: alive, study: study };
  if (alive) {
    document.body.innerHTML = '<div id="msg" style="padding:40px">La aplicación se encuentra abierta en otra ventana. El contenido se actualizará con el contexto nuevo.</div>';
    try { new BroadcastChannel('synapse').postMessage({ type: 'open-study', study: study }); } catch (e) {}
    return;
  }
  var pass = new URLSearchParams();
  params.forEach(function (v, k) { if (k !== 'winpass' && k !== 'delay') pass.set(k, v); });
  setTimeout(function () { location.href = '/ImageViewer/layout?' + pass.toString(); }, Number(params.get('delay') || 600));
})();
</script></body></html>`;

const VIEWER = `<!doctype html><html><head><meta charset="utf-8"><title>Visor</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}#vp{position:absolute;inset:0;width:100%;height:100%;display:block}#gl{position:absolute;left:0;top:0;width:60%;height:60%}</style>
</head><body><canvas id="vp"></canvas><script>
(function () {
  var params = new URLSearchParams(location.search);
  var S = window.__viewer = {
    t0: Date.now(), study: params.get('study'), studies: [params.get('study')],
    startDpr: devicePixelRatio, startW: innerWidth, startH: innerHeight, startX: screenX, startY: screenY, startOW: outerWidth, startOH: outerHeight,
    resizes: [], restoreAttempted: false
  };
  document.title = 'Visor - ' + S.study;
  // selfWarn=once|always: el propio visor muestra el aviso de instancia unica.
  var sw = params.get('selfWarn');
  if (sw === 'always' || (sw === 'once' && !sessionStorage.getItem('selfWarned'))) {
    sessionStorage.setItem('selfWarned', '1');
    S.selfWarned = true;
    document.addEventListener('DOMContentLoaded', function () {
      var d = document.createElement('div');
      d.style.cssText = 'position:absolute;inset:0;background:#000;color:#ddd;padding:40px;font:16px sans-serif';
      d.textContent = 'La aplicación se encuentra abierta en otra ventana.';
      document.body.appendChild(d);
    });
  }
  var beat = function () { localStorage.setItem('synapseViewerLock', JSON.stringify({ ts: Date.now(), study: S.study })); };
  beat(); setInterval(beat, 700);
  addEventListener('pagehide', function () { localStorage.removeItem('synapseViewerLock'); });
  if (params.has('dcm')) {
    // Como el ClinicalContextManager de Synapse: latido de 2,8 s y, al salir,
    // solo se detiene (la anotacion queda "viva" hasta 6 s).
    var dcmId = Math.random().toString(36).slice(2, 12);
    var dcmBeat = function () { var t = Date.now(); localStorage.setItem('dcm-cc-\t2\t_Default\tViewer', ['dcm.cc.value', 3, dcmId, '_Default', t, t].join('\t')); };
    dcmBeat(); var dcmHandle = setInterval(dcmBeat, 2800);
    addEventListener('unload', function () { clearInterval(dcmHandle); });
    S.dcmId = dcmId;
  }
  if (!params.has('zombie')) {
    new BroadcastChannel('synapse').onmessage = function (e) {
      if (e.data && e.data.type === 'open-study') {
        S.study = e.data.study; S.studies.push(e.data.study); document.title = 'Visor - ' + S.study;
        for (var i = 0; i < 10; i++) fetch('/img?study=' + encodeURIComponent(S.study) + '&i=' + i).then(function (r) { return r.arrayBuffer(); });
      }
    };
  }
  var c = document.getElementById('vp');
  function draw() {
    var g = c.getContext('2d'); g.fillStyle = '#123'; g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = '#fff'; g.beginPath(); g.arc(c.width / 2, c.height / 2, Math.min(c.width, c.height) / 4, 0, 7); g.stroke();
  }
  document.addEventListener('DOMContentLoaded', function () {
    S.dclDpr = devicePixelRatio; S.dclW = innerWidth; S.dclH = innerHeight;
    c.width = Math.round(innerWidth * devicePixelRatio); c.height = Math.round(innerHeight * devicePixelRatio); draw();
  });
  addEventListener('resize', function (e) {
    S.resizes.push({ t: Date.now() - S.t0, w: innerWidth, h: innerHeight, ow: outerWidth, oh: outerHeight, sx: screenX, sy: screenY, dpr: devicePixelRatio, trusted: e.isTrusted });
    if (params.has('goodResize')) { c.width = Math.round(innerWidth * devicePixelRatio); c.height = Math.round(innerHeight * devicePixelRatio); draw(); }
  });
  var bug = params.get('layoutBug');
  S.panel = false;
  function setLayout(w, h) {
    S.layout = { w: w, h: h };
    c.style.width = w + 'px'; c.style.height = h + 'px';
    c.width = w; c.height = h; draw();
  }
  var vp2 = null;
  if (bug === 'inner') {
    vp2 = document.createElement('canvas'); vp2.id = 'vp2';
    vp2.style.cssText = 'position:absolute;left:0;top:0';
    document.body.appendChild(vp2);
  }
  function setVp2(w, h) { if (!vp2) return; vp2.style.width = w + 'px'; vp2.style.height = h + 'px'; vp2.width = w; vp2.height = h; S.vp2 = { w: w, h: h }; }
  function fitLayout() {
    setLayout(S.panel ? Math.round(innerWidth * 0.6) : innerWidth, innerHeight);
    setVp2(Math.round(innerWidth * 0.4), Math.round(innerHeight * 0.4));
  }
  if (vp2) document.addEventListener('DOMContentLoaded', fitLayout);
  function restoreGeometry() {
    S.restoreAttempted = true;
    try { window.resizeTo(800, 600); window.moveTo(0, 0); } catch (e) {}
    if (bug === 'restore') setLayout(800, 600); // cree que la ventana quedo de 800x600
  }
  if (params.has('resizeLoop')) {
    // Synapse "insiste": en cada resize vuelve a pedir su tamano.
    addEventListener('resize', function () { S.loopCalls = (S.loopCalls || 0) + 1; try { window.resizeTo(800, 600); } catch (e) {} });
  }
  if (bug) {
    addEventListener('resize', fitLayout); // con un resize usa el tamano real
    window.changeImage = function () {
      if (bug === 'restore') restoreGeometry();
      else if (bug === 'short') setLayout(innerWidth, innerHeight - 10);
      else if (bug === 'inner') setVp2(Math.round(innerWidth * 0.4), Math.round(innerHeight * 0.4) - 10);
      else setLayout(innerWidth, innerHeight + 40);
    };
    window.togglePanel = function () { S.panel = !S.panel; fitLayout(); };
  }
  if (params.has('tall')) {
    // Contenido mas alto que la ventana: la pagina se puede desplazar.
    var tall = document.createElement('div');
    tall.style.cssText = 'position:absolute;left:0;top:0;width:10px;height:250%';
    document.body.appendChild(tall);
  }
  if (params.has('iframe')) {
    // Visor que dibuja dentro de un iframe del mismo origen.
    var f = document.createElement('iframe');
    f.src = '/ImageViewer/frame' + (params.has('webgl') ? '?webgl=1' : '');
    f.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0';
    document.body.appendChild(f);
  } else if (params.has('webgl')) {
    var gl = document.createElement('canvas'); gl.id = 'gl'; document.body.appendChild(gl);
    var ctx = gl.getContext('webgl');
    gl.width = 800; gl.height = 480;
    S.webgl = !!ctx;
    var ext = ctx && ctx.getExtension('WEBGL_lose_context');
    S.loseContext = function () { if (ext) ext.loseContext(); return !!ext; };
  }
  if (params.has('thumbs')) {
    var tmode = params.get('thumbs');
    var bar = document.createElement('div'); bar.id = 'bar';
    bar.style.cssText = 'position:absolute;left:0;right:0;top:0;height:120px;background:#333;display:flex;gap:8px;padding:8px;box-sizing:border-box';
    for (var k = 0; k < 3; k++) { var th = document.createElement('canvas'); th.className = 'th'; th.width = 60; th.height = 60; th.style.cssText = 'width:60px;height:60px;background:#888'; bar.appendChild(th); }
    document.body.appendChild(bar);
    c.style.top = '120px'; c.style.height = 'calc(100% - 120px)';
    var cache = function () {
      var r = c.getBoundingClientRect(); S.cache = { left: r.left, top: r.top };
      c.width = Math.round(r.width * devicePixelRatio); c.height = Math.round(r.height * devicePixelRatio); draw();
    };
    document.addEventListener('DOMContentLoaded', cache);
    addEventListener('resize', cache);
    var dragging = false; S.drops = 0;
    bar.addEventListener('mousedown', function (e) { if (e.target.className === 'th') dragging = true; });
    addEventListener('mouseup', function (e) {
      if (!dragging) return; dragging = false;
      if (e.target !== c) return;
      S.drops++;
      setTimeout(function () {
        if (tmode === 'moved') { bar.style.height = '80px'; c.style.top = '80px'; c.style.height = 'calc(100% - 80px)'; }
        else S.cache = { left: S.cache.left, top: S.cache.top + 25 };
      }, 150);
    });
    S.mouseError = function () { var r = c.getBoundingClientRect(); return Math.round(Math.hypot(r.left - S.cache.left, r.top - S.cache.top)); };
  }
  addEventListener('load', function () {
    S.loaded = Date.now() - S.t0;
    // Synapse "restaura" el tamano/posicion guardados del visor.
    setTimeout(restoreGeometry, 300);
  });
})();
</script></body></html>`;

const FRAME = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000}canvas{position:absolute;left:0;top:0;width:70%;height:70%}</style></head>
<body><canvas id="c"></canvas><script>
(function () {
  var c = document.getElementById('c'); c.width = 900; c.height = 600;
  window.__frame = { clicks: 0 };
  addEventListener('pointerdown', function () { window.__frame.clicks++; });
  if (location.search.indexOf('webgl') >= 0) {
    var ctx = c.getContext('webgl'); var ext = ctx && ctx.getExtension('WEBGL_lose_context');
    window.__frame.loseContext = function () { if (ext) ext.loseContext(); return !!ext; };
  } else {
    var g = c.getContext('2d'); g.fillStyle = '#234'; g.fillRect(0, 0, 900, 600);
  }
})();
</script></body></html>`;

function start(port) {
  const { key, cert } = makeCert();
  const blob = Buffer.alloc(20000, 7);
  const server = https.createServer({ key, cert }, (req, res) => {
    const u = new URL(req.url, "https://sjdpacs.synapsetimed.cl");
    const send = (code, type, body) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    if (u.pathname === "/Synapse/Web") return send(200, "text/html; charset=utf-8", WORKLIST);
    if (u.pathname === "/WebQuery/Index") return send(200, "text/html; charset=utf-8", LAUNCHER);
    if (u.pathname === "/ImageViewer/layout") {
      if (u.searchParams.get("status")) return send(Number(u.searchParams.get("status")), "text/html", "<h1>Error</h1>");
      return send(200, "text/html; charset=utf-8", VIEWER);
    }
    if (u.pathname === "/ImageViewer/frame") return send(200, "text/html; charset=utf-8", FRAME);
    if (u.pathname === "/img") return send(200, "application/octet-stream", blob);
    send(404, "text/plain", "no");
  });
  return new Promise((resolve) => server.listen(port || 0, "127.0.0.1", () => resolve(server)));
}

module.exports = { start };

if (require.main === module) {
  start(Number(process.argv[2] || 8443)).then((s) => console.log("mock Synapse en https://127.0.0.1:" + s.address().port));
}
