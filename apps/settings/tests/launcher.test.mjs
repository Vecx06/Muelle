import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import test from "node:test";
import { transformWithEsbuild } from "vite";

async function load(relative) {
  const filename = fileURLToPath(new URL(relative, import.meta.url));
  const { code } = await transformWithEsbuild(readFileSync(filename, "utf8"), filename, { format: "cjs" });
  const module = { exports: {} };
  new Function("require", "module", "exports", code)(createRequire(filename), module, module.exports);
  return module.exports;
}

const { evaluate, looksLikeMath, formatResult } = await load("../src/launcher/calc.ts");
const { score, rank, normalize } = await load("../src/launcher/search.ts");
const { fanLayout, chooseStackView } = await load("../src/launcher/stackLayout.ts");

test("calculator handles everyday expressions", () => {
  for (const [input, expected] of [
    ["2+2", 4],
    ["12*(3+4)", 84],
    ["2^10", 1024],
    ["2^3^2", 512],
    ["-3^2", -9],
    ["10/4", 2.5],
    ["3,5 + 1,25", 4.75],
    ["15% de 300", 45],
    ["15% of 300", 45],
    ["50%", 0.5],
    ["sqrt(81)", 9],
    ["raiz(16) + 1", 5],
    ["2pi", 2 * Math.PI],
    ["3(4+1)", 15],
    ["5!", 120],
    ["3x4", 12],
    ["6 × 7", 42],
    ["8 ÷ 2", 4],
    ["log(1000)", 3],
    ["ln(e)", 1],
  ]) {
    const value = evaluate(input);
    assert.ok(value !== null, input);
    assert.ok(Math.abs(value - expected) < 1e-9, `${input} = ${value}, esperado ${expected}`);
  }
});

test("calculator ignores text that is not math", () => {
  for (const input of ["", "chrome", "2026", "hola-mundo", "notas.txt", "1/0", "(2+3", "foo(2)", "2++"]) {
    assert.equal(evaluate(input), null, input);
  }
  assert.equal(looksLikeMath("visual studio"), false);
  assert.equal(looksLikeMath("7*6"), true);
});

test("results are formatted without floating point noise", () => {
  assert.equal(formatResult(0.1 + 0.2, "es-CL"), "0,3");
  assert.equal(formatResult(1234567.5, "en-US"), "1,234,567.5");
  assert.equal(formatResult(1e20, "en-US"), "1e+20");
});

test("search ranks prefixes, word starts, initials and substrings in that order", () => {
  assert.equal(normalize("Música"), "musica");
  assert.ok(score("Música", "musica") === 1000);
  const prefix = score("Notepad++", "note");
  const word = score("Microsoft Edge", "edge");
  const initials = score("Visual Studio Code", "vsc");
  const inside = score("Steam", "tea");
  const fuzzy = score("Notepad", "ntpd");
  assert.ok(prefix > word && word > initials && initials > inside && inside > fuzzy && fuzzy > 0);
  assert.equal(score("Spotify", "xyz"), 0);
  assert.equal(score("Spotify", ""), 0);
});

test("rank boosts frequently opened apps without beating a much better match", () => {
  const apps = [
    { id: "a", name: "Calculadora" },
    { id: "b", name: "Calendario" },
    { id: "c", name: "Discord" },
  ];
  const plain = rank(apps, "cal", (app) => app.name, (app) => app.id);
  assert.deepEqual(plain.map((r) => r.item.id).sort(), ["a", "b"]);
  const used = rank(apps, "cal", (app) => app.name, (app) => app.id, { b: 40 });
  assert.equal(used[0].item.id, "b");
  const exact = rank(apps, "discord", (app) => app.name, (app) => app.id, { a: 1000 });
  assert.equal(exact[0].item.id, "c");
});

test("stack view follows macOS automatic choice", () => {
  assert.equal(chooseStackView("auto", 6, "bottom"), "fan");
  assert.equal(chooseStackView("auto", 30, "bottom"), "grid");
  assert.equal(chooseStackView("auto", 4, "left"), "grid");
  assert.equal(chooseStackView("fan", 30, "bottom"), "fan");
  assert.equal(chooseStackView("grid", 2, "bottom"), "grid");
});

test("fan items rise from the dock icon and curve away without overlapping", () => {
  const spots = fanLayout(10, { x: 500, y: 1000 }, 1);
  assert.equal(spots.length, 10);
  for (let i = 1; i < spots.length; i++) {
    assert.ok(spots[i].y < spots[i - 1].y, "sube");
    assert.ok(spots[i].x >= spots[i - 1].x, "se curva hacia la derecha");
    assert.ok(spots[i - 1].y - spots[i].y >= 50, "no se tapan");
  }
  assert.ok(spots[0].y < 1000);
});

const model = await load("../src/launcher/launchpadModel.ts");
const app = (id, name = id) => ({ id, name });

test("launchpad keeps saved order and folders, adds new apps alphabetically", () => {
  const apps = [app("c", "Chrome"), app("a", "Arc"), app("s", "Steam"), app("e", "Epic Games"), app("n", "Nuevo")];
  const saved = model.parseSaved(["s", { folder: "f1", name: "Juegos", apps: ["e", "x-uninstalled"] }, "c", 42, null]);
  const tiles = model.arrange(apps, saved, "es");
  // La carpeta quedó con una sola app instalada: vuelve a ser esa app.
  assert.deepEqual(tiles.map((t) => t.id), ["s", "e", "c", "a", "n"]);
  const withFolder = model.arrange(apps, [{ folder: "f1", name: "Juegos", apps: ["s", "e"] }, "c"], "es");
  assert.equal(withFolder[0].kind, "folder");
  assert.deepEqual(withFolder[0].apps.map((a) => a.id), ["s", "e"]);
  assert.deepEqual(model.serialize(withFolder)[0], { folder: "f1", name: "Juegos", apps: ["s", "e"] });
  assert.equal(model.allApps(withFolder).length, 5);
});

test("dropping an app on another makes a named folder, on a folder adds to it", () => {
  const tiles = model.arrange([app("s", "Steam"), app("v", "VALORANT"), app("r", "Roblox"), app("w", "Word")], ["s", "v", "r", "w"], "es");
  let id = 0;
  const named = (apps) => model.guessCategory(apps) ?? "Carpeta";
  const one = model.dropOnto(tiles, "v", "s", named, () => `f${++id}`);
  assert.deepEqual(one.map((t) => t.id), ["f1", "r", "w"]);
  assert.equal(one[0].name, "games");
  const two = model.dropOnto(one, "r", "f1", named, () => `f${++id}`);
  assert.deepEqual(two[0].apps.map((a) => a.id), ["s", "v", "r"]);
  assert.deepEqual(model.dropOnto(two, "f1", "w", named, () => "x").map((t) => t.id), ["f1", "w"], "una carpeta no entra en otra");
});

test("taking apps out of a folder dissolves it when one app is left", () => {
  const tiles = [{ kind: "folder", id: "f", name: "X", apps: [app("a"), app("b")] }, { kind: "app", id: "c", app: app("c") }];
  const out = model.takeOut(tiles, "f", "b", 2);
  assert.deepEqual(out.map((t) => `${t.kind}:${t.id}`), ["app:a", "app:c", "app:b"]);
  const three = [{ kind: "folder", id: "f", name: "X", apps: [app("a"), app("b"), app("d")] }];
  const kept = model.takeOut(three, "f", "a", 0);
  assert.equal(kept[0].id, "a");
  assert.deepEqual(kept[1].apps.map((x) => x.id), ["b", "d"]);
  assert.deepEqual(model.moveInFolder(three, "f", "d", 0)[0].apps.map((x) => x.id), ["d", "a", "b"]);
  assert.equal(model.rename(three, "f", "Mías")[0].name, "Mías");
});

test("folder names follow what the apps have in common", () => {
  assert.equal(model.guessCategory([app("1", "Word"), app("2", "Excel")]), "productivity");
  assert.equal(model.guessCategory([app("1", "Visual Studio Code"), app("2", "Terminal")]), "development");
  assert.equal(model.guessCategory([app("1", "Discord"), app("2", "Spotify"), app("3", "Telegram")]), "social");
  assert.equal(model.guessCategory([app("1", "Zzz"), app("2", "Qqq")]), null);
});

const { springAt, springCurve, SPRINGS } = await load("../src/launcher/spring.ts");

test("springs start at 0, settle at 1 and bounce only when underdamped", () => {
  for (const spring of Object.values(SPRINGS)) {
    assert.equal(springAt(spring, 0), 0);
    const curve = springCurve(spring);
    assert.ok(curve.easing.startsWith("linear(0, ") && curve.easing.endsWith(", 1)"));
    assert.ok(curve.duration > 150 && curve.duration < 1500, `${curve.duration} ms`);
  }
  const peak = (spring) => Math.max(...Array.from({ length: 200 }, (_, i) => springAt(spring, i / 100)));
  assert.ok(peak(SPRINGS.bouncy) > 1.03, "rebota");
  assert.ok(peak({ stiffness: 200, damping: 40 }) <= 1.0001, "crítico: no rebota");
});
