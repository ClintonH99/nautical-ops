import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import accessMode from "../api/access-mode.mjs";

const require = createRequire(
  new URL("../yachy-app/package.json", import.meta.url),
);
const { JSDOM } = require("jsdom");
const asset = (name) =>
  readFileSync(new URL("../yachy-app/public/" + name, import.meta.url), "utf8");
const script = asset("access-mode.js");

test("public homepage hides commercial options until a paid response is confirmed", async () => {
  for (const mode of ["unknown", "free", "paid"]) {
    const dom = new JSDOM(asset("landing.html"), {
      runScripts: "outside-only",
    });
    const { window } = dom;
    try {
      const style = window.document.createElement("style");
      style.textContent = asset("access-mode.css");
      window.document.head.appendChild(style);
      const display = (selector) =>
        window.getComputedStyle(window.document.querySelector(selector))
          .display;
      assert.equal(display("#no-pricing"), "none");
      window.fetch = async () => ({
        ok: mode !== "unknown",
        json: async () => ({ mode }),
      });
      await window.eval(script);
      assert.equal(display("#no-pricing") === "none", mode !== "paid");
      assert.equal(
        display('a[href="#no-pricing"]') === "none",
        mode !== "paid",
      );
      assert.equal(display("[data-free]") !== "none", mode === "free");
    } finally {
      window.close();
    }
  }
});

test("legacy public pages redirect in free mode and only load checkout scripts in paid mode", async () => {
  for (const page of ["checkout", "pricing"]) {
    const html = asset(page + ".html");
    assert.ok(html.includes(`data-commercial-page="${page}"`));
    assert.doesNotMatch(html, /<script src="\/paddle-checkout/);
    for (const mode of ["unknown", "free", "paid"]) {
      const loaded = [],
        redirects = [];
      const document = {
        body: { dataset: { commercialPage: page } },
        documentElement: { dataset: {} },
        createElement: () => ({}),
        head: { appendChild: (el) => loaded.push(el.src) },
      };
      await runInNewContext(script, {
        document,
        fetch: async () => ({ ok: true, json: async () => ({ mode }) }),
        location: { replace: (url) => redirects.push(url) },
      });
      assert.deepEqual(redirects, mode === "free" ? ["/app"] : []);
      assert.deepEqual(
        loaded,
        page === "checkout" && mode === "paid"
          ? ["/paddle-checkout-config.js", "/paddle-checkout.js"]
          : [],
      );
    }
  }
});

test("public mode endpoint returns only the commercial setting and fails closed", async (t) => {
  const oldUrl = process.env.EXPO_PUBLIC_SUPABASE_URL,
    oldKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  process.env.EXPO_PUBLIC_SUPABASE_URL = "http://localhost";
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = "synthetic-key";
  t.after(() => {
    for (const [key, value] of [
      ["EXPO_PUBLIC_SUPABASE_URL", oldUrl],
      ["EXPO_PUBLIC_SUPABASE_ANON_KEY", oldKey],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let value = "free";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.pathname, "/rest/v1/rpc/get_access_mode");
    assert.equal(options.headers.apikey, "synthetic-key");
    return { ok: true, json: async () => value };
  });
  const res = {
    setHeader(name, v) {
      assert.equal(v, "no-store");
    },
    status(n) {
      this.code = n;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  for (value of ["free", "paid", "invalid"]) {
    await accessMode({ method: "GET" }, res);
    assert.equal(res.code, value === "invalid" ? 503 : 200);
    assert.deepEqual(res.body, {
      mode: value === "invalid" ? "unknown" : value,
    });
  }
});
