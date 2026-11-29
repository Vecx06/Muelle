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
