/** Our logo and pictures, served at /_brand/ (docs/brand.md). */
import bridge from "./brand/bridge.svg";
import iconPng from "./brand/icon.png";
import icon from "./brand/icon.svg";
import linkPreview from "./brand/link-preview.png";
import logo from "./brand/logo.svg";

export const BRAND: Record<string, string | ArrayBuffer> = {
  "bridge.svg": bridge,
  "icon.png": iconPng,
  "icon.svg": icon,
  "link-preview.png": linkPreview,
  "logo.svg": logo,
};
