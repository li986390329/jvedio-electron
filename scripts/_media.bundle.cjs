"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// electron/utils/media-extensions.ts
var media_extensions_exports = {};
__export(media_extensions_exports, {
  PICTURE_EXT: () => PICTURE_EXT,
  PICTURE_EXT_PROBE_ORDER: () => PICTURE_EXT_PROBE_ORDER,
  VIDEO_EXT: () => VIDEO_EXT,
  lowerExt: () => lowerExt
});
module.exports = __toCommonJS(media_extensions_exports);
var path = __toESM(require("path"));
var toExtSet = (list) => new Set(list.map((e) => "." + e.toLowerCase()));
var VIDEO_EXT = toExtSet([
  "3g2",
  "3gp",
  "3gp2",
  "3gpp",
  "amr",
  "amv",
  "asf",
  "avi",
  "bdmv",
  "bik",
  "d2v",
  "divx",
  "drc",
  "dsa",
  "dsm",
  "dss",
  "dsv",
  "evo",
  "f4v",
  "flc",
  "fli",
  "flic",
  "flv",
  "hdmov",
  "ifo",
  "ivf",
  "m1v",
  "m2p",
  "m2t",
  "m2ts",
  "m2v",
  "m4b",
  "m4p",
  "m4v",
  "mkv",
  "mp2v",
  "mp4",
  "mp4v",
  "mpe",
  "mpeg",
  "mpg",
  "mpls",
  "mpv2",
  "mpv4",
  "mov",
  "mts",
  "ogm",
  "ogv",
  "pss",
  "pva",
  "qt",
  "ram",
  "ratdvd",
  "rm",
  "rmm",
  "rmvb",
  "roq",
  "rpm",
  "smil",
  "smk",
  "swf",
  "tp",
  "tpr",
  "ts",
  "vob",
  "vp6",
  "webm",
  "wm",
  "wmp",
  "wmv"
]);
var PICTURE_EXT = toExtSet([
  "png",
  "jpg",
  "jpeg",
  "bmp",
  "jpe",
  "ico",
  "gif",
  "webp",
  "tif",
  "tiff"
]);
var PICTURE_EXT_PROBE_ORDER = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".bmp",
  ".jpe",
  ".ico",
  ".tif",
  ".tiff"
];
function lowerExt(fileName) {
  if (!fileName) return "";
  return path.extname(fileName).toLowerCase();
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PICTURE_EXT,
  PICTURE_EXT_PROBE_ORDER,
  VIDEO_EXT,
  lowerExt
});
