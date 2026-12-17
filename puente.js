// Synapse: cierre del examen al salir (unload)
// Corre en las páginas de Synapse antes que sus scripts (MAIN world, document_start). Si el navegador bloquea el evento
// «unload» (Chrome y Edge desde oct. 2026), ejecuta en «pagehide» los handlers con los que Synapse cierra el examen que
// deja. Si «unload» funciona (por la cabecera que agrega rules.json o por la política del registro de TIMED), no hace nada.
// Es la misma función unloadBridge() de Kylapse (sm.src.js). Estado, en la consola de la página: __KYL_UL.info()
(()=>{
function unloadBridge(){const W=window,D=document;if(W.__KYL_UL)return W.__KYL_UL;
 const st={on:false,temprano:D.readyState=='loading',jq:0,attr:0,ran:0,hecho:false,err:''};W.__KYL_UL=st;
 try{const p=D.permissionsPolicy||D.featurePolicy;st.on=!!(p&&typeof p.allowsFeature=='function'&&!p.allowsFeature('unload'))}catch(e){}
 // líneas para los paneles de tiempos (como método: terser cambia los nombres de las funciones sueltas)
 st.info=()=>{if(!st.on)return ['unload: el navegador lo ejecuta (no hace falta el puente)'];let f=[];try{f=st.firmas()}catch(e){}
  return ['unload: bloqueado por el navegador · puente '+(st.temprano?'puesto mientras la página cargaba':'puesto después de cargar (recupera jQuery y los posteriores)')+' · '+f.length+' handler(s) de Synapse'+(st.err?' · error: '+st.err:''),...f.slice(0,5).map(x=>'  · '+x)]};
 if(!st.on)return st;
 const fns=new Set(),ET=EventTarget.prototype,add=ET.addEventListener,rem=ET.removeEventListener,esU=(t,ty)=>t===W&&String(ty).toLowerCase()=='unload';
 ET.addEventListener=function(ty,f){if(f&&esU(this,ty))fns.add(f);return add.apply(this,arguments)};
 ET.removeEventListener=function(ty,f){if(f&&esU(this,ty))fns.delete(f);return rem.apply(this,arguments)};
 // window.onunload = f: con «unload» bloqueado el navegador lo descarta; se guarda aquí (solo si se alcanza a enganchar antes)
 let attr=null;try{const d=Object.getOwnPropertyDescriptor(W,'onunload');if(d&&d.configurable&&d.set)Object.defineProperty(W,'onunload',{configurable:true,enumerable:d.enumerable,get(){return attr},set(v){attr=typeof v=='function'?v:null;try{d.set.call(W,v)}catch(e){}}})}catch(e){}
 const jqH=()=>{try{const J=W.jQuery,d=J&&J._data&&J._data(W),h=d&&d.events&&d.events.unload;return h&&h.length&&!(d.handle&&fns.has(d.handle))?h:null}catch(e){return null}};
 const firma=f=>{let s='';try{const g=typeof f=='function'?f:f&&f.handleEvent;s=(g&&g.name?g.name+': ':'')+Function.prototype.toString.call(g).replace(/\s+/g,' ').slice(0,70)}catch(e){}return s.replace(/\d{3,}/g,'#')};
 st.firmas=()=>{const o=[];let jd=null;try{jd=W.jQuery&&W.jQuery._data&&W.jQuery._data(W)}catch(e){}
  fns.forEach(f=>{if(jd&&f===jd.handle)((jd.events&&jd.events.unload)||[]).forEach(x=>o.push('jQuery '+firma(x.handler)));else o.push(firma(f))});
  const h=jqH();if(h)h.forEach(x=>o.push('jQuery '+firma(x.handler)));if(attr)o.push('onunload '+firma(attr));return o};
 const run=()=>{if(st.hecho)return;st.hecho=true;const ev=new Event('unload');
  const call=f=>{try{typeof f=='function'?f.call(W,ev):f.handleEvent(ev);st.ran++}catch(x){st.err=String(x&&x.message||x).slice(0,80)}};
  [...fns].forEach(call);
  // jQuery guarda sus handlers aunque el navegador haya ignorado su addEventListener('unload'); triggerHandler los corre (y también onunload)
  let viaJq=false;const h=jqH();if(h){st.jq=h.length;try{W.jQuery(W).triggerHandler('unload');viaJq=true}catch(x){st.err=String(x&&x.message||x).slice(0,80)}}
  if(!viaJq&&attr){st.attr=1;call(attr)}};
 st.run=run;
 add.call(W,'pagehide',run);
 // si la página vuelve desde la caché atrás/adelante ya «descargada», se recarga para que Synapse parta limpio
 add.call(W,'pageshow',e=>{if(e.persisted&&st.hecho)location.reload()});
 return st}
unloadBridge();
})();
