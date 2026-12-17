/* Gazapo — Worker de fondo (equivalente a un actor dedicado / Task.detached).
   Procesa datos y píxeles FUERA del hilo principal. Nunca toca DOM, ni estado
   visual, ni localStorage: solo recibe datos transferibles y devuelve resultados
   (Blob / objeto) al hilo principal, que es el único que pinta. */
'use strict';

self.onmessage = async function (e) {
  const msg = e.data || {};
  const id = msg.id;
  try {
    switch (msg.op) {
      case 'encode':
      case 'thumbnail': {
        const bmp = msg.payload && msg.payload.bitmap;
        if (!bmp) throw new Error('missing bitmap');
        const w = msg.op === 'thumbnail' ? (msg.payload.w || 96) : bmp.width;
        const h = msg.op === 'thumbnail' ? (msg.payload.h || 96) : bmp.height;
        const c = new OffscreenCanvas(w, h);
        const ctx = c.getContext('2d');
        ctx.drawImage(bmp, 0, 0, w, h);
        const blob = await c.convertToBlob(msg.op === 'thumbnail'
          ? { type: 'image/jpeg', quality: 0.82 }
          : { type: 'image/png' });
        try { if (bmp.close) bmp.close(); } catch (_) {}
        self.postMessage({ id: id, ok: true, result: blob });
        return;
      }
      case 'noise': {
        // Genera el buffer de ruido de los aplausos FUERA del hilo principal.
        // 4 s de audio = ~176.400 muestras: generarlas en main haca tirar fps.
        const len = msg.payload.length;
        const rate = msg.payload.rate;
        const buf = new Float32Array(len);
        for (let i = 0; i < len; i++) buf[i] = Math.random() * 2 - 1;
        self.postMessage({ id: id, ok: true, result: buf.buffer, rate: rate }, [buf.buffer]);
        return;
      }
      case 'parse':
        self.postMessage({ id: id, ok: true, result: JSON.parse(msg.payload) });
        return;
      case 'stringify':
        self.postMessage({ id: id, ok: true, result: JSON.stringify(msg.payload) });
        return;
      default:
        throw new Error('unknown op: ' + msg.op);
    }
  } catch (err) {
    self.postMessage({ id: id, ok: false, error: String(err) });
  }
};
