/**
 * Automated axe-core accessibility checks for the public and dashboard
 * pages named in issue #125: `/`, `/docs`, `/dashboard`, `/verify/new`.
 *
 * How it works: each route's real page component is server-rendered with
 * the app's own providers (auth/theme/agent) inside a MemoryRouter, the
 * resulting markup is loaded into jsdom, and axe-core runs against that
 * document. Protected routes are rendered inside the real AppShell
 * (sidebar/header/main landmarks) with a seeded local test user; only the
 * ProtectedRoute auth gate itself is bypassed, because its session check
 * is effect-driven and never resolves during server rendering.
 *
 * Scope/limitations, honestly: jsdom has no layout engine, so axe rules
 * that need rendered geometry or computed styles (most notably
 * color-contrast) report as "incomplete" rather than pass/fail here.
 * Structural/semantic rules — labels, alt text, heading order, landmark
 * and ARIA usage, duplicate ids, button/link names — are fully checked.
 * The test fails on any critical or serious violation; moderate/minor
 * findings are printed for visibility but do not fail the build.
 *
 * Run via `npm run test:a11y` (also included in `npm test`). Both use
 * --test-force-exit: importing the app creates a Supabase client whose
 * auth/realtime timers keep the Node process alive after the checks
 * finish, even after stopAutoRefresh/disconnect in the after() hook.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { JSDOM } from "jsdom";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const dom = new JSDOM(
  `<!doctype html><html lang="en"><head><title>VeraOS</title></head><body><div id="root"></div></body></html>`,
  { url: "http://localhost/", pretendToBeVisual: true },
);

// Expose the jsdom window as the global environment BEFORE importing any
// app modules: several of them (supabase client, auth/theme providers)
// read window/localStorage at module or first-render time.
const g = globalThis as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
g.localStorage = dom.window.localStorage;
g.HTMLElement = dom.window.HTMLElement;
g.HTMLInputElement = dom.window.HTMLInputElement;
g.Element = dom.window.Element;
g.Node = dom.window.Node;
g.SVGElement = dom.window.SVGElement;
g.MutationObserver = dom.window.MutationObserver;
g.CustomEvent = dom.window.CustomEvent;
g.Event = dom.window.Event;
g.KeyboardEvent = dom.window.KeyboardEvent;
g.MouseEvent = dom.window.MouseEvent;
g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
g.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
g.cancelAnimationFrame = (id: number) => clearTimeout(id);
if (!dom.window.matchMedia) {
  dom.window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
g.matchMedia = dom.window.matchMedia;
class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
g.ResizeObserver = g.ResizeObserver ?? ObserverStub;
g.IntersectionObserver = g.IntersectionObserver ?? ObserverStub;

// Seed a local operator so authenticated chrome (header/sidebar) renders
// the signed-in state instead of the signed-out one.
dom.window.localStorage.setItem(
  "vera_auth_user_v1",
  JSON.stringify({
    id: "usr_a11y_test",
    name: "Accessibility Test Operator",
    email: "a11y@vera-os.local",
    role: "operator",
    invitationStatus: "invited",
    createdAt: "2026-01-01T00:00:00.000Z",
  }),
);

// axe-core and the app modules must be imported only after the jsdom
// globals above exist: axe captures window/document at load time and
// otherwise refuses to run, and app modules read localStorage on import.
// They are loaded in before() rather than with top-level await, which
// leaves the Node test runner waiting on a pending module promise.
type Axe = typeof import("axe-core").default;
type Component = React.ComponentType<{ children?: React.ReactNode }>;
let axe: Axe;
let Providers: Component;
let AppShell: Component;
let supabase: typeof import("../../src/lib/supabase.ts").supabase;
const pageElements = new Map<string, React.ReactElement>();

before(async () => {
  axe = (await import("axe-core")).default;
  Providers = (await import("../../src/app/providers.tsx")).Providers;
  AppShell = (await import("../../src/components/layout/AppShell.tsx")).AppShell;
  supabase = (await import("../../src/lib/supabase.ts")).supabase;
  const { LandingPage } = await import("../../src/pages/LandingPage.tsx");
  const { Docs } = await import("../../src/pages/Docs.tsx");
  const { Dashboard } = await import("../../src/pages/Dashboard.tsx");
  const { NewVerification } = await import("../../src/pages/NewVerification.tsx");
  pageElements.set("/", <LandingPage />);
  pageElements.set("/docs", <Docs />);
  pageElements.set("/dashboard", <Dashboard />);
  pageElements.set("/verify/new", <NewVerification />);
});

// Importing the app creates a Supabase client whose auth auto-refresh
// timer would otherwise keep the test process alive after the checks.
after(async () => {
  await supabase?.auth.stopAutoRefresh().catch(() => {});
  await supabase?.removeAllChannels().catch(() => {});
  await supabase?.realtime.disconnect().catch(() => {});
  dom.window.close();
});

interface RouteCase {
  path: string;
  /** Render inside AppShell (the authenticated layout) like the real router. */
  inShell: boolean;
}

const ROUTES: RouteCase[] = [
  { path: "/", inShell: false },
  { path: "/docs", inShell: false },
  { path: "/dashboard", inShell: true },
  { path: "/verify/new", inShell: true },
];

function renderRoute(route: RouteCase): string {
  const element = pageElements.get(route.path);
  assert.ok(element, `no page component loaded for ${route.path}`);
  const tree = route.inShell ? (
    <Routes>
      <Route element={<AppShell />}>
        <Route path={route.path} element={element} />
      </Route>
    </Routes>
  ) : (
    element
  );
  return renderToString(
    <Providers>
      <MemoryRouter initialEntries={[route.path]}>{tree}</MemoryRouter>
    </Providers>,
  );
}

for (const route of ROUTES) {
  test(`axe-core: ${route.path} has no critical/serious violations`, async () => {
    const html = renderRoute(route);
    assert.ok(html.length > 500, `${route.path} rendered suspiciously little markup`);

    dom.window.document.body.innerHTML = `<div id="root">${html}</div>`;
    dom.window.document.title = "VeraOS";

    const results = await axe.run(dom.window.document, {
      resultTypes: ["violations", "incomplete"],
    });

    const blocking = results.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    const advisory = results.violations.filter(
      (v) => v.impact !== "critical" && v.impact !== "serious",
    );
    for (const v of advisory) {
      console.log(
        `[a11y][${route.path}] advisory ${v.impact}: ${v.id} (${v.nodes.length} node(s)) — ${v.help}`,
      );
    }
    for (const v of results.incomplete) {
      console.log(
        `[a11y][${route.path}] incomplete (needs real browser): ${v.id} (${v.nodes.length} node(s))`,
      );
    }

    const detail = blocking
      .map(
        (v) =>
          `${v.impact}: ${v.id} — ${v.help} (${v.helpUrl})\n` +
          v.nodes
            .slice(0, 5)
            .map((n) => `    ${n.target.join(" ")} :: ${n.html.slice(0, 200)}`)
            .join("\n"),
      )
      .join("\n");
    assert.equal(
      blocking.length,
      0,
      `${route.path} has ${blocking.length} critical/serious axe violation(s):\n${detail}`,
    );
  });
}
