import { chromium, expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { developmentOidcToken, demoCredentials, immutablePreview, login, NetworkGuard, previewOrigin, requestAllowed } from "./browser.mts";
import { inspectPreview } from "./operations.mts";

const preview = "https://bodegon-villa-maria-git-feature-o-d2cffd-matiasfurques-projects.vercel.app";
test("fija el navegador al despliegue READY de la rama y del commit verificados", () => {
  const sha = "a".repeat(40);
  const deployment = {
    url: "bodegon-villa-maria-fixture1-matiasfurques-projects.vercel.app",
    projectId: "prj_eLaA3TUJ1p1A6ljGXFZjB4l31mnA", ownerId: "team_faIIg7pVDzFTnUWcg5Kh2zOf",
    target: null, readyState: "READY", meta: { githubCommitSha: sha, githubCommitRef: "feature/operation-simulator",
      githubRepo: "bodegon-villa-maria", githubOrg: "matiasfurque" },
  };
  expect(immutablePreview(deployment, sha)).toBe("https://" + deployment.url);
  for (const change of [{ target: "production" }, { readyState: "BUILDING" }, { projectId: "otro" },
    { url: "bodegon-villa-maria.vercel.app" }, { meta: { ...deployment.meta, githubCommitRef: "main" } }]) {
    expect(() => immutablePreview({ ...deployment, ...change }, sha)).toThrow();
  }
  expect(() => immutablePreview(deployment, "b".repeat(40))).toThrow();
});
test("exige un deployment exacto y bloquea Production aun en la lista", () => {
  expect(previewOrigin(preview, preview, [preview])).toBe(preview);
  expect(() => previewOrigin(preview, "", [preview])).toThrow();
  expect(() => previewOrigin("https://bodegon-villa-maria.vercel.app", preview, [preview])).toThrow();
  expect(() => previewOrigin("http://localhost:3000", "http://localhost:3000", ["http://localhost:3000"])).toThrow();
  const other = "https://bodegon-villa-maria-other-matiasfurques-projects.vercel.app";
  expect(() => previewOrigin(other, other, [other])).toThrow("verificada");
  const production = "https://bodegon-villa-maria.vercel.app";
  expect(() => previewOrigin(production, production, [production])).toThrow();
  expect(() => demoCredentials({})).toThrow("credenciales");
});

test("solo acepta un OIDC de Development vigente sin exponer el token en errores", () => {
  const token = (environment: string, exp: number) =>
    "fixture." + Buffer.from(JSON.stringify({ environment, exp })).toString("base64url") + ".signature";
  const now = Math.floor(Date.now() / 1000);
  const valid = token("development", now + 60);
  expect(developmentOidcToken({ VERCEL_OIDC_TOKEN: valid })).toBe(valid);
  expect(() => developmentOidcToken({ VERCEL_OIDC_TOKEN: token("development", now - 1) })).toThrow("vigente");
  expect(() => developmentOidcToken({ VERCEL_OIDC_TOKEN: token("production", now + 60) })).toThrow("Development");
});

test("limita el permiso al método, ruta y origen previstos", async () => {
  const login = { method: "POST", path: "/api/auth/login" };
  expect(requestAllowed(preview, new URL("/api/auth/login", preview), "POST", login)).toBe(true);
  expect(requestAllowed(preview, new URL("/api/auth/login?extra=1", preview), "POST", login)).toBe(false);
  expect(requestAllowed(preview, new URL("/api/pedidos", preview), "POST", login)).toBe(false);
  expect(requestAllowed(preview, new URL("https://example.invalid/api/auth/login"), "POST", login)).toBe(false);
  const guard = new NetworkGuard(preview);
  await expect(guard.once({ method: "POST", path: "/api/cuentas", validate: () => true },
    () => { throw new Error("No debe presionar el botón."); })).rejects.toThrow("deshabilitadas");
});

test("inspecciona dos sesiones en Chromium y bloquea escrituras y redirecciones", async () => {
  test.skip(process.env.BVM_SIM_BROWSER_TEST !== "1", "Habilitar con BVM_SIM_BROWSER_TEST=1 y Chromium instalado.");
  const received: string[] = [];
  const authOnLogin: boolean[] = [];
  const authHeader = "x-vercel-trusted-oidc-idp-token";
  const server = createServer((req, res) => {
    const path = new URL(req.url!, "http://localhost").pathname;
    received.push(`${req.method} ${path}`);
    if (path === "/login") authOnLogin.push(req.headers[authHeader] === "fixture-token");
    if (path === "/redir") {
      res.writeHead(307, { location: "/redirected" }).end();
    } else if (path === "/login") {
      res.setHeader("Content-Type", "text/html");
      res.end(`<form><input autocomplete="username"><input autocomplete="current-password" type="password">
        <button>Ingresar</button></form><script>
        document.querySelector("form").onsubmit = async (event) => {
          event.preventDefault();
          const [user, pass] = document.querySelectorAll("input");
          const r = await fetch("/api/auth/login", {method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({usuario:user.value, password:pass.value})});
          if (r.ok) location.href = "/dashboard";
        };</script>`);
    } else if (path === "/api/auth/login") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const user = JSON.parse(body).usuario;
        res.writeHead(200, { "Set-Cookie": `role=${user}; Path=/; HttpOnly`, "Content-Type": "application/json" }).end("{}");
      });
    } else if (path === "/dashboard") {
      res.setHeader("Content-Type", "text/html");
      if (req.headers.cookie === "role=mozo") {
        res.end(`<div class="tabs"><button onclick="document.querySelector('.workspace').hidden=false">Operaciones</button></div>
          <section class="workspace" hidden><div class="panel"><h2>Mesas</h2>
            <button class="table-card" onclick="document.querySelector('#table').hidden=false"><h3>Mesa 4</h3><p class="status Libre">Libre</p></button>
            <button class="table-card"><h3>Mesa 5</h3><p class="status Ocupada">Ocupada</p></button></div><div id="table" class="panel" hidden><h2>Mesa 4</h2><button class="product-option"><span><strong>Producto de prueba</strong><small>Entradas</small></span></button>
            <button disabled>Enviar pedido</button></div></section>
          <script>fetch("/api/catalogs"); fetch("/api/products");</script>`);
      } else if (req.headers.cookie === "role=cocina") {
        res.end(`<div class="tabs"><button onclick="document.querySelector('.kitchen-board').hidden=false">Cocina</button></div>
          <section class="kitchen-board" hidden><h2>Cocina</h2><div class="preset-filter"><button>Pendiente</button>
          <button>En preparacion</button><button>Listo</button>
          <button onclick="this.className='active';document.querySelector('.kitchen-ticket .status').textContent='Entregado';document.querySelector('.kitchen-actions').replaceChildren()">Entregado</button></div><article class="kitchen-ticket"><div class="kitchen-ticket-head"><span class="auth-eyebrow">Pedido #42</span><span class="status">En preparacion</span></div><div class="kitchen-actions"><button disabled>Pendiente</button><button>Listo</button></div></article></section>`);
      } else res.writeHead(401).end();
    } else if (path === "/api/products") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify([{ id: 1, nombre: "Producto de prueba", activo: true }]));
    } else if (path === "/api/catalogs") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ metodosPago: [{ nombre: "Efectivo" }], cocinaEstados: ["Pendiente","En preparacion","Listo","Entregado"].map(nombre => ({nombre})) }));
    } else {
      res.writeHead(404).end();
    }
  });
  // Browser fixture on loopback only; the simulator's Preview gate forbids loopback.
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BVM_SIM_TEST_CHANNEL });
    const operator = async () => {
      const context = await browser!.newContext({ serviceWorkers: "block" });
      const guard = new NetworkGuard(origin, false, "fixture-token");
      await guard.install(context);
      return { page: await context.newPage(), guard };
    };
    const [waiter, cook] = await Promise.all([operator(), operator()]);
    const credentials: Record<"waiter" | "cook", Parameters<typeof login>[2]> = {
      waiter: { user: "mozo", password: "fixture" }, cook: { user: "cocina", password: "fixture" },
    };
    expect(await inspectPreview(waiter, cook, origin, credentials)).toEqual({
      waiterTabs: ["Operaciones"], cookTabs: ["Cocina"],
      tables: [{ number: 4, status: "Libre" }, { number: 5, status: "Ocupada" }],
      freeTables: [4], products: [{ name: "Producto de prueba", category: "Entradas" }],
      sellableCount: 1, productPickerMatchesCatalog: true,
      waiterControls: [{ name: "Enviar pedido", enabled: false }],
      tickets: [{ order: "Pedido #42", status: "En preparacion", availableActions: ["Listo"] }],
      deliveredTickets: [{ order: "Pedido #42", status: "Entregado", availableActions: [] }],
      paymentNames: ["Efectivo"], kitchenStates: ["Pendiente","En preparacion","Listo","Entregado"],
    });
    expect(await waiter.page.evaluate(() => fetch("/api/pedidos", { method:"POST" }).then(() => false, () => true))).toBe(true);
    expect(authOnLogin).toEqual([true, true]);
    const otherOrigin = origin.replace("127.0.0.1", "localhost");
    await expect(waiter.page.goto(otherOrigin + "/external")).rejects.toThrow();
    expect(received).not.toContain("GET /external");
    await expect(waiter.page.goto(`${origin}/redir`)).rejects.toThrow();
    expect(received.filter((entry) => entry.startsWith("POST"))).toEqual(["POST /api/auth/login", "POST /api/auth/login"]);
    expect(received).not.toContain("GET /redirected");
  } finally {
    await browser?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
