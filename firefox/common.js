'use strict';
// Used only by extension pages. No page script receives the model key or a portrait.
const Fit = (() => {
  function webURL(s) {
    try {
      const u = new URL(s);
      if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) return '';
      u.hash = '';
      return u.href;
    } catch { return ''; }
  }
  function cropBox(r, width, height) {
    if (!r || ![r.x, r.y, r.w, r.h, r.vw, r.vh].every(Number.isFinite)
      || r.vw <= 0 || r.vh <= 0 || r.w <= 0 || r.h <= 0) return null;
    const sx = width/r.vw, sy = height/r.vh;
    const x = Math.max(0, Math.round(r.x*sx)), y = Math.max(0, Math.round(r.y*sy));
    const w = Math.min(width, Math.round((r.x+r.w)*sx))-x;
    const h = Math.min(height, Math.round((r.y+r.h)*sy))-y;
    return w >= 48 && h >= 48 ? {x, y, w, h} : null;
  }
  function encode(source, box) {
    const {x,y,w,h} = box || {x:0, y:0, w:source.width, h:source.height};
    if (Math.min(w,h) < 48) throw Error('Choose a larger image.');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', {alpha:false});
    for (const limit of [1536, 1250, 960, 768]) {
      const scale = Math.min(1, limit/Math.max(w,h));
      canvas.width = Math.round(w*scale);
      canvas.height = Math.round(h*scale);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source,x,y,w,h,0,0,canvas.width,canvas.height);
      const data = canvas.toDataURL('image/jpeg', 0.91);
      if (data.startsWith('data:image/jpeg;base64,') && data.length < 1999000) return data;
    }
    throw Error('Choose a smaller photo.');
  }
  async function normalise(blob, rect) {
    if (!(blob instanceof Blob) || !blob.size || blob.size > 32*1024*1024 ||
        !/^image\/(jpeg|png|webp|avif|gif|bmp)$/i.test(blob.type)) {
      throw Error('Choose a JPEG, PNG, WebP or AVIF under 32 MB. Export HEIC as JPEG first.');
    }
    const bitmap = await createImageBitmap(blob, {imageOrientation:'from-image'}).catch(() => {
      throw Error('Firefox could not read that photo. Try a JPEG or PNG.');
    });
    try {
      const box = rect && cropBox(rect,bitmap.width,bitmap.height);
      if (rect && !box) throw Error('Select a larger area.');
      return encode(bitmap, box);
    } finally { bitmap.close(); }
  }
  function progressText(status, data) {
    if (status === 'queued') return data.position ? 'In queue · '+data.position : 'In queue';
    if (status === 'processing') return data.progress?.step
      ? 'Rendering · '+data.progress.step+' / '+data.progress.steps : 'Preparing image…';
    if (status === 'completed') return 'Ready';
    return 'Needs attention';
  }
  return {webURL,cropBox,normalise,progressText};
})();
if (typeof module !== 'undefined') module.exports = Fit;
