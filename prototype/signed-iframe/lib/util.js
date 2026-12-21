// Imported by app.js with a relative path, to check that module imports keep the token.

export const IMPORTED = true;

/** Resolves true if `promise` settles successfully within `ms`, false otherwise. */
export async function succeeds(promise, ms = 4000) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try {
    return await Promise.race([promise.then(() => true, () => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves when an image loads, rejects when it fails. */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => (img.naturalWidth > 0 ? resolve(img) : reject(new Error("empty")));
    img.onerror = () => reject(new Error("error"));
    img.src = src;
  });
}

/** Rejects unless the response is 2xx. */
export async function fetchOk(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}
