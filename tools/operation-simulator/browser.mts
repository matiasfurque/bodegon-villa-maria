import { chromium, type APIResponse, type BrowserContext, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { allowedTestOrigin, testOrigin } from "./restaurant.mts";

const simulatorPreview = "https://bodegon-villa-maria-git-feature-o-d2cffd-matiasfurques-projects.vercel.app";

export function previewOrigin(value: string, verified: string, allowed: string[]) {
  const origin = allowedTestOrigin(value, allowed);
  if (origin !== verified || origin !== simulatorPreview) {
    throw new Error("La inspección requiere el origen exacto de la Preview verificada del simulador.");
  }
  return origin;
}

export function immutablePreview(deployment: Record<string, unknown>, expectedCommit: string) {
  const meta = shape(deployment.meta);
  if (!/^[a-f0-9]{40}$/.test(expectedCommit) || meta.githubCommitSha !== expectedCommit ||
      meta.githubCommitRef !== "feature/operation-simulator" || meta.githubOrg !== "matiasfurque" ||
      meta.githubRepo !== "bodegon-villa-maria" || deployment.projectId !== "prj_eLaA3TUJ1p1A6ljGXFZjB4l31mnA" ||
      deployment.ownerId !== "team_faIIg7pVDzFTnUWcg5Kh2zOf" || deployment.target !== null ||
      deployment.readyState !== "READY" || typeof deployment.url !== "string" ||
      !/^bodegon-villa-maria-[a-z0-9]+-matiasfurques-projects\.vercel\.app$/.test(deployment.url)) {
    throw new PreviewAccessError("El despliegue no coincide con la Preview, la rama y el commit esperados.");
  }
  return `https://${deployment.url}`;
}

export async function resolveSimulatorDeployment(expectedCommit: string) {
  const path = "/v13/deployments/" + new URL(simulatorPreview).hostname;
  const args = ["--offline", "vercel", "api", path, "--scope", "matiasfurques-projects", "--raw"];
  const env = { ...process.env };
  for (const key of ["BVM_SIM_WAITER_PASSWORD", "BVM_SIM_COOK_PASSWORD", "DATABASE_URL", "DIRECT_URL", "AUTH_SECRET", "VERCEL_OIDC_TOKEN"]) delete env[key];
  try {
    // Only fixed CLI arguments reach cmd.exe. Never pass credentials on the command line.
    const windows = process.platform === "win32";
    const { stdout } = await promisify(execFile)(windows ? "cmd.exe" : "npx",
      windows ? ["/d", "/c", "npx.cmd", ...args] : args, { env, timeout: 45_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return immutablePreview(shape(JSON.parse(stdout)), expectedCommit);
  } catch {
    throw new PreviewAccessError("No se pudo verificar el despliegue de esta rama y commit con la CLI de Vercel.");
  }
}

export function requestAllowed(origin: string, url: URL, method: string, permit?: { method: string; path: string }) {
  if (url.origin !== origin) return false;
  if (method === "GET" || method === "HEAD") return true;
  return url.search === "" && method === permit?.method && url.pathname === permit.path;
}

const trustedOidcHeader = "x-vercel-trusted-oidc-idp-token";

export class PreviewAccessError extends Error {}

export function developmentOidcToken(env: NodeJS.ProcessEnv): string {
  const token = env.VERCEL_OIDC_TOKEN;
  const parts = token?.split(".") ?? [];
  if (!token || parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw new PreviewAccessError("Falta un token OIDC de Vercel válido. Iniciá la inspección mediante vercel env run.");
  }
  let claims: Record<string, unknown>;
  try {
    claims = shape(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  } catch {
    throw new PreviewAccessError("El token OIDC de Vercel tiene un formato inválido.");
  }
  // Local preflight only. Vercel validates the signature and Trusted Sources rule.
  if (claims.environment !== "development" || typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
    throw new PreviewAccessError("El token OIDC debe ser de Development y estar vigente.");
  }
  return token;
}

type Permit = { method: string; path: string; validate: (body: unknown) => boolean };
type Capture = { status: number; body: unknown };

export class NetworkGuard {
  readonly origin: string;
  readonly allowOperations: boolean;
  private readonly oidcToken?: string;
  private pending?: { permit: Permit; sent: boolean; receive: (result: Capture) => void };

  constructor(origin: string, allowOperations = false, oidcToken?: string) {
    this.origin = testOrigin(origin);
    this.allowOperations = allowOperations;
    this.oidcToken = oidcToken;
  }

  async install(context: BrowserContext) {
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      const pending = this.pending;
      if (!requestAllowed(this.origin, url, method, pending?.sent ? undefined : pending?.permit)) {
        await route.abort();
        return;
      }

      const write = method !== "GET" && method !== "HEAD";
      if (write && pending) {
        pending.sent = true;
        let valid = false;
        try { valid = pending.permit.validate(request.postDataJSON()); } catch { /* deny malformed body */ }
        if (!valid) {
          pending.receive({ status: 0, body: null });
          await route.abort();
          return;
        }
      }

      let response: APIResponse | undefined;
      try {
        // Inspect redirects ourselves. Chromium routing can skip later redirect hops.
        const headers = await request.allHeaders();
        delete headers[trustedOidcHeader];
        if (this.oidcToken) headers[trustedOidcHeader] = this.oidcToken;
        response = await route.fetch({ headers, maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        if (write && pending) {
          let body: unknown = null;
          if (response.ok() && url.pathname !== "/api/auth/login") body = await response.json();
          pending.receive({ status: response.status(), body });
        }
        const location = response.headers()["location"];
        if (response.status() >= 300 && response.status() < 400 && location) {
          await route.abort();
          return;
        }
        await route.fulfill({ response });
      } catch {
        if (write && pending) pending.receive({ status: 0, body: null });
        await route.abort().catch(() => {});
      } finally {
        await response?.dispose().catch(() => {});
      }
    });
  }

  async once(permit: Permit, click: () => Promise<void>): Promise<unknown> {
    if (permit.path !== "/api/auth/login" && !this.allowOperations) {
      throw new Error("Las escrituras operativas están deshabilitadas.");
    }
    if (this.pending) throw new Error("Ya hay una acción pendiente de confirmación.");
    let receive!: (result: Capture) => void;
    const observed = new Promise<Capture>((resolve) => { receive = resolve; });
    this.pending = { permit, sent: false, receive };
    const timer = setTimeout(() => receive({ status: 0, body: null }), 20_000);
    try {
      await click();
      const result = await observed;
      if (permit.path === "/api/auth/login" && (result.status === 401 || result.status === 403)) {
        throw new PreviewAccessError("El inicio de sesión de la cuenta de prueba devolvió HTTP " + result.status + ". Revisá sus credenciales o el acceso de Preview.");
      }
      if (result.status < 200 || result.status >= 300) {
        const detail = result.status ? `HTTP ${result.status}` : "sin confirmación";
        throw new Error(`Acción interrumpida (${permit.method} ${permit.path}, ${detail}). Revisá el panel antes de reintentar.`);
      }
      return result.body;
    } finally {
      clearTimeout(timer);
      this.pending = undefined;
    }
  }
}

type Credentials = { user: string; password: string };
export type Operator = { page: Page; guard: NetworkGuard };

export function demoCredentials(env: NodeJS.ProcessEnv) {
  const read = (role: "WAITER" | "COOK") => {
    const user = env[`BVM_SIM_${role}_USER`];
    const password = env[`BVM_SIM_${role}_PASSWORD`];
    if (!user?.trim() || !password) throw new Error(`Faltan las credenciales externas de ${role}.`);
    return { user, password };
  };
  const waiter = read("WAITER");
  const cook = read("COOK");
  if (waiter.user === cook.user) throw new Error("Usá cuentas distintas para Mozo y Cocinero.");
  return { waiter, cook };
}

export async function withPreview<T>(
  origin: string, token: string, signal: AbortSignal, action: (waiter: Operator, cook: Operator) => Promise<T>,
) {
  signal.throwIfAborted();
  const browser = await chromium.launch({ handleSIGINT: false, timeout: 15_000 });
  const abort = () => { void browser.close().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const open = async () => {
      const context = await browser.newContext({ serviceWorkers: "block" });
      const guard = new NetworkGuard(origin, false, token);
      await guard.install(context);
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      return { guard, page };
    };
    const [waiter, cook] = await Promise.all([open(), open()]);
    return await action(waiter, cook);
  } finally {
    signal.removeEventListener("abort", abort);
    await browser.close();
  }
}

function shape(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export async function login(operator: Operator, origin: string, credential: Credentials, section: "Operaciones" | "Cocina") {
  const { page, guard } = operator;
  const response = await page.goto(new URL("/login", origin).href, { waitUntil: "domcontentloaded" }).catch(() => {
    throw new PreviewAccessError("No se pudo abrir /login. Revisá conectividad y la regla Development → Preview de Trusted Sources.");
  });
  if (!response?.ok()) {
    throw new PreviewAccessError(`La Preview devolvió HTTP ${response?.status() ?? "desconocido"} al abrir /login. Revisá la protección de Vercel.`);
  }
  await page.locator('input[autocomplete="username"]').fill(credential.user);
  await page.locator('input[autocomplete="current-password"]').fill(credential.password);
  await guard.once({ method: "POST", path: "/api/auth/login", validate: (body) => {
    const data = shape(body);
    return data.usuario === credential.user && data.password === credential.password;
  } }, () => page.getByRole("button", { name: "Ingresar", exact: true }).click());
  await page.waitForURL(new URL("/dashboard", origin).href);
  await page.locator(".tabs").getByRole("button", { name: section, exact: true }).click();
}

export { shape };
