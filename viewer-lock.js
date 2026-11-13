// viewer-lock.js
// Corre en el "MAIN world" (el contexto JS de Synapse), antes que cualquier
// script de la pagina, en todas las paginas y frames de Synapse.
//
// EL AVISO «La aplicacion se encuentra abierta en otra ventana. El contenido
// se actualizara con el contexto nuevo.»
// El visor de Synapse se registra en localStorage como «Viewer» (clave
// "dcm-cc-<tab>2<tab>_Default<tab>Viewer" = identidad del documento + hora) y
// renueva esa hora cada 2,8 s. La lanzadera considera que hay un visor vivo
// si esa hora tiene menos de 6 s; en ese caso no abre el visor: manda el
// estudio al "otro" visor y muestra el aviso.
// Al salir, el visor solo detiene su latido (evento "unload"): NO borra su
// registro. Y el boton «A» del CWM abre el estudio en la MISMA ventana
// (la llamada "Synapse"): el visor se va, entra la lanzadera y, durante esos
// 6 s, ve el registro del visor que acaba de irse y cree que hay otro abierto.
// Lo mismo pasa si cierras el visor y abres otro estudio enseguida.
//
// Aqui se hace lo que Synapse deberia hacer al salir (lo mismo que su propio
// unSetAppName): cuando ESTE documento se va (pagehide), si el registro
// «Viewer» sigue siendo SUYO (la misma identidad que este documento escribio),
// se borra. Si otro visor lo tomo, no se toca. Se puede desactivar en Opciones.

(() => {
  "use strict";
  if (window.__pacsDmLock) return; // ya instalado (reinyeccion tras actualizar)
  window.__pacsDmLock = true;

  const PREFIX = "dcm-cc-";
  const ROLE = "\tViewer";
  let enabled = true; // lo actualiza content.js segun Opciones
  let store = null;
  try {
    store = window.localStorage;
  } catch (e) {
    return; // almacenamiento bloqueado: nada que hacer
  }
  if (!store) return;

  const isRoleKey = (k) => typeof k === "string" && k.startsWith(PREFIX) && k.endsWith(ROLE);
  // Valor: "dcm.cc.value<tab>3<tab><identidad><tab>_Default<tab><hora><tab><hora>"
  const identityOf = (v) => String(v == null ? "" : v).split("\t")[2] || "";
  const timeOf = (v) => Number(String(v == null ? "" : v).split("\t")[4]) || 0;

  // Registro «Viewer» escrito por ESTE documento (o null).
  let own = null;

  // Se observa (sin cambiar nada) lo que Synapse escribe en localStorage para
  // saber que identidad usa este documento. Primero se escribe y despues se
  // mira: si algo falla aqui, la escritura de Synapse ya se hizo igual.
  const proto = window.Storage && Storage.prototype;
  const original = proto && proto.setItem;
  if (typeof original !== "function") return;
  const wrapped = function setItem(key, value) {
    const result = original.apply(this, arguments);
    try {
      if (this === store && isRoleKey(String(key))) {
        const identity = identityOf(value);
        if (identity) own = { key: String(key), identity };
      }
    } catch (e) { /* nada */ }
    return result;
  };
  try {
    const d = Object.getOwnPropertyDescriptor(proto, "setItem") || {};
    Object.defineProperty(proto, "setItem", {
      value: wrapped,
      writable: true,
      configurable: true,
      enumerable: !!d.enumerable,
    });
  } catch (e) {
    return;
  }

  window.addEventListener("pacs-dm:config", (e) => {
    try {
      const cfg = JSON.parse(e.detail);
      if (typeof cfg.releaseViewerLock === "boolean") enabled = cfg.releaseViewerLock;
    } catch (err) { /* nada */ }
  });

  function release(why) {
    if (!enabled || !own) return;
    try {
      const current = store.getItem(own.key);
      if (current === null || identityOf(current) !== own.identity) return; // ya no es nuestro
      const ageMs = Date.now() - timeOf(current);
      store.removeItem(own.key);
      try {
        window.dispatchEvent(
          new CustomEvent("pacs-dm:lock", {
            detail: JSON.stringify({ type: "viewer-lock-released", why, ageMs, top: window === window.top }),
          })
        );
      } catch (err) { /* nada */ }
    } catch (e) { /* nada */ }
  }

  // "pagehide" llega siempre al cerrar la ventana o al navegar (tambien con el
  // boton «A»), antes del "unload" de Synapse. Si la pagina vuelve desde la
  // cache (pageshow), el latido de Synapse vuelve a registrarla solo.
  window.addEventListener("pagehide", () => release("pagehide"), true);
})();
