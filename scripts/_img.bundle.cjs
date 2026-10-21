"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/utils/image.utils.ts
var image_utils_exports = {};
__export(image_utils_exports, {
  cachedRatio: () => cachedRatio,
  coverUrl: () => coverUrl,
  hasImageExt: () => hasImageExt,
  isDecodableImage: () => isDecodableImage,
  isRemoteUrl: () => isRemoteUrl,
  measureRatio: () => measureRatio,
  parseImageUrls: () => parseImageUrls,
  pickImage: () => pickImage,
  rememberRatio: () => rememberRatio,
  thumbUrl: () => thumbUrl,
  toFileUrl: () => toFileUrl
});
module.exports = __toCommonJS(image_utils_exports);
var EXT_LISTS = {
  /** 能塞进 <img src> 且能被解码 */
  decodable: /\.(png|jpe?g|bmp|ico|gif|webp|avif|apng|svg)(\?|#|$)/i,
  /** 保存图片时可沿用的扩展名（含 tif：虽不能显示，但作为下载文件名是合法的） */
  saveable: /\.(png|jpe?g|bmp|ico|gif|webp|avif|apng|svg|tiff?)(\?|#|$)/i
};
function hasImageExt(name) {
  return EXT_LISTS.saveable.test(String(name || ""));
}
function isDecodableImage(src) {
  const s = String(src ?? "").trim();
  if (!s) return false;
  if (/^(https?:|data:|blob:)/i.test(s)) return true;
  return EXT_LISTS.decodable.test(s);
}
function toFileUrl(p) {
  const s = String(p ?? "").trim();
  if (!s) return "";
  if (/^(file:|https?:|data:|blob:)/i.test(s)) return s;
  return "file:///" + encodeURI(s.replace(/\\/g, "/")).replace(/#/g, "%23");
}
function isRemoteUrl(u) {
  return /^(https?:|data:|blob:)/i.test(String(u ?? "").trim());
}
function pickImage(localPath, remoteUrl) {
  const local = toFileUrl(localPath);
  if (local) return local;
  const remote = String(remoteUrl ?? "").trim();
  return isRemoteUrl(remote) ? remote : "";
}
function parseImageUrls(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    const o = JSON.parse(String(raw));
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}
function coverUrl(o) {
  return pickImage(o.bigimage_local, o.bigimage || o.BigImageUrl);
}
function thumbUrl(o) {
  return pickImage(o.smallimage_local, o.smallimage || o.SmallImageUrl);
}
var ratioCache = /* @__PURE__ */ new Map();
var RATIO_CACHE_MAX = 3e3;
function cachedRatio(url) {
  if (!url) return null;
  const v = ratioCache.get(url);
  return typeof v === "number" ? v : null;
}
function measureRatio(url, onReady) {
  if (!url || ratioCache.has(url)) return;
  const probe = new Image();
  probe.onload = () => {
    const w = probe.naturalWidth || 0;
    const h = probe.naturalHeight || 0;
    if (w <= 0 || h <= 0) return;
    if (ratioCache.size >= RATIO_CACHE_MAX) ratioCache.clear();
    const r = w / h;
    ratioCache.set(url, r);
    onReady(r);
  };
  probe.src = url;
}
function rememberRatio(url, r) {
  if (!url || !r || !isFinite(r)) return;
  if (ratioCache.size >= RATIO_CACHE_MAX) ratioCache.clear();
  ratioCache.set(url, r);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  cachedRatio,
  coverUrl,
  hasImageExt,
  isDecodableImage,
  isRemoteUrl,
  measureRatio,
  parseImageUrls,
  pickImage,
  rememberRatio,
  thumbUrl,
  toFileUrl
});
