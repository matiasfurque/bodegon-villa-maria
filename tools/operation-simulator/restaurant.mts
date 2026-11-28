const productionHosts = new Set([
  "bodegonvillamaria.com.ar", "www.bodegonvillamaria.com.ar",
  "bodegon-villa-maria.vercel.app",
]);

export function testOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("El origen de prueba debe ser una URL válida.");
  }

  const host = url.hostname.replace(/\.$/, "");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(host);
  if (productionHosts.has(host) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash ||
      (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))) {
    throw new Error("El destino debe ser un origen de prueba HTTPS o un origen local, sin credenciales ni ruta.");
  }
  return url.origin;
}

export function allowedTestOrigin(value: string, allowed: string[]): string {
  const origin = testOrigin(value);
  if (!allowed.map(testOrigin).includes(origin)) {
    throw new Error("El destino no figura en la lista de orígenes de prueba.");
  }
  return origin;
}

// The dry run has no browser or HTTP transport. Playwright actions
// must check the origin before navigation and reject off-origin redirects.
