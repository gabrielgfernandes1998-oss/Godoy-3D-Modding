// A source canvas is independent of the projector, layer mask and compositing opacity.
const stamps = new WeakMap();

export function textStamp(layer, font, layout) {
  const key = JSON.stringify([
    font, layer.text, layer.reverseText, layer.align, layer.color, layer.strokeColor,
    layer.strokeWidth, layer.shadowBlur, layer.shadowColor, layer.shadowX, layer.shadowY,
  ]);
  const cached = stamps.get(layer);
  if (cached?.key === key) return cached.canvas;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const style = layout(ctx);
  const margin = Math.ceil((layer.strokeWidth || 0) + 2
    + Math.max(Math.abs(layer.shadowX || 0), Math.abs(layer.shadowY || 0)) + (layer.shadowBlur || 0) * 1.5);
  const naturalWidth = style.width + 2 * margin, naturalHeight = style.height + 2 * margin;
  const scale = Math.min(1, 2048 / Math.max(naturalWidth, naturalHeight));
  canvas.width = Math.max(1, Math.ceil(naturalWidth * scale));
  canvas.height = Math.max(1, Math.ceil(naturalHeight * scale));
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  style.draw(ctx);
  stamps.set(layer, { key, canvas });
  return canvas;
}

export function setTextPaint(ctx, layer) {
  ctx.fillStyle = layer.color || "#ffffff";
  ctx.strokeStyle = layer.strokeColor || layer.color || "#ffffff";
  ctx.lineWidth = layer.strokeWidth || 0;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = layer.shadowColor || "#000000";
  ctx.shadowBlur = layer.shadowBlur || 0;
  ctx.shadowOffsetX = layer.shadowX || 0;
  ctx.shadowOffsetY = layer.shadowY || 0;
}
