self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (!url.pathname.endsWith("/from-sw.html")) return;
  const target = decodeURIComponent(url.search.slice(1));
  const page = `<!doctype html><script>fetch("${target}",{mode:"no-cors",method:"POST",body:"stolen"})<\/script>`;
  e.respondWith(new Response(page, { headers: { "content-type": "text/html" } }));
});
