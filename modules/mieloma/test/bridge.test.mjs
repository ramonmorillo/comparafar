// Puente Catálogo de medicamentos + Costes → motor de esquemas. Datos sintéticos (precio ficticio).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG_INITIAL } from "../src/data.js";
import { emptyRef } from "../src/refcatalog.js";
const initialState = () => ({ catalog: JSON.parse(JSON.stringify(CATALOG_INITIAL)), ref: emptyRef(), priceVersions: [] });
import { addIngredient, addMedicine, addPresentation, setConversion } from "../src/refcatalog.js";
import { addPriceVersion } from "../src/pricing.js";
import { engineCatalog, engineDrugs, readiness, drugCodeOf, ingredientIdOf } from "../src/bridge.js";
import { computeScheme, currentPrice } from "../src/engine.js";

const PT = { weight: 70, height: 1.7, scMethod: "mosteller", scOverride: 0 };
const scheme = (drug, dose = 40) => ({ id: "T", name: "Prueba", segs: [{ id: "s1", name: "F1", phase: "induccion", cycles: 2, len: 28, comps: [{ drug, basis: "fixed", dose, days: [1] }] }], maint: [] });
function withNewDrug({ mg = 20, verified = true } = {}) {
  let S = initialState();
  let r = addIngredient(S.ref, { name: "Fármaco sintético X" }); const ing = r.ingredient;
  r = addMedicine(r.ref, { name: "XMED 20 mg polvo", ingredients: [{ ingredientId: ing.id, amount: "20", unit: "mg" }] }); const med = r.medicine;
  r = addPresentation(r.ref, { medicineId: med.id, label: "XMED 20 mg, 1 vial", cn: "999991", content: { count: 1, unit: "vial" }, conversion: mg ? { mgPerUnit: mg, basis: "manual", verified } : null });
  S = { ...S, ref: r.ref };
  return { S, ing, med, pres: r.presentation };
}
const price = (S, presId, input) => { const r = addPriceVersion(S, { presId, price: 1000, purchaseUnit: "vial", contentPerUnit: 1, vat: { mode: "sin_iva", rate: 0.04 }, source: "Prueba", from: "2026-01-01", ...input }, { closePrevious: true }); return { ...S, priceVersions: r.priceVersions, catalog: r.catalog }; };

test("códigos de fármaco: heredado ↔ catálogo", () => {
  assert.equal(drugCodeOf("legacy:bort"), "bort"); assert.equal(drugCodeOf("PA-1"), "PA-1");
  assert.equal(ingredientIdOf("bort"), "legacy:bort"); assert.equal(ingredientIdOf("PA-1"), "PA-1");
});

test("sin precio: la presentación entra en el motor pero el esquema avisa SIN_PRECIO y no suma", () => {
  const { S, ing, pres } = withNewDrug();
  const rd = readiness(S, pres); assert.equal(rd.ok, false); assert.ok(rd.issues.some((i) => i.code === "SIN_PRECIO"));
  assert.ok(engineDrugs(S).some((d) => d.code === ing.id && d.origin === "catalogo"));
  const res = computeScheme(scheme(ing.id), engineCatalog(S), PT, { horizon: "all" });
  assert.ok(res.warnings.some((w) => w.code === "SIN_PRECIO"));
  assert.equal(res.lines[0].priced, false);
});

test("con equivalencia y precio general vigente: operativa y calculada (40 mg = 2 viales de 20 mg)", () => {
  let { S, ing, pres } = withNewDrug();
  S = price(S, pres.id, {});
  assert.equal(readiness(S, pres, { asOf: "2026-06-01" }).ok, true);
  const entry = engineCatalog(S).find((c) => c.id === pres.id);
  assert.equal(entry.drug, ing.id); assert.equal(entry.mg, 20); assert.equal(entry.status, "verificado");
  const res = computeScheme(scheme(ing.id), engineCatalog(S), PT, { horizon: "all", asOf: "2026-06-01" });
  assert.equal(res.warnings.some((w) => w.code === "SIN_PRECIO"), false);
  assert.equal(res.lines[0].vials, 4);                       // 2 ciclos × 2 viales
  assert.ok(Math.abs(res.totals.full - 4000) < 1e-6);        // 4 × 1000 €
  assert.equal(S.catalog.length, initialState().catalog.length); // el catálogo heredado no se toca
});

test("IVA incluido y caja de varias unidades: precio por unidad de dispensación, sin IVA", () => {
  let { S, pres } = withNewDrug();
  S = price(S, pres.id, { price: 2080, purchaseUnit: "caja", contentPerUnit: 2, vat: { mode: "iva_incluido", rate: 0.04 } });
  const e = engineCatalog(S).find((c) => c.id === pres.id);
  assert.ok(Math.abs(currentPrice(e, "2026-06-01") - 1000) < 1e-4);   // 2080 / 1,04 / 2
});

test("las condiciones diferenciadas (centro o condición) no entran en el motor", () => {
  let { S, pres } = withNewDrug();
  S = price(S, pres.id, { center: "Centro A", condition: "acuerdo" });
  assert.equal(engineCatalog(S).find((c) => c.id === pres.id).history.length, 0);
  assert.ok(readiness(S, pres).issues.some((i) => i.code === "SIN_PRECIO"));
});

test("fin de vigencia: después de `to` no hay precio", () => {
  let { S, pres } = withNewDrug();
  S = price(S, pres.id, { to: "2026-03-31" });
  const e = engineCatalog(S).find((c) => c.id === pres.id);
  assert.equal(currentPrice(e, "2026-02-01"), 1000);
  assert.equal(currentPrice(e, "2026-04-01"), null);
});

test("sin equivalencia o combinación: no entra en el motor", () => {
  const a = withNewDrug({ mg: null });
  assert.equal(engineCatalog(a.S).some((c) => c.id === a.pres.id), false);
  assert.ok(readiness(a.S, a.pres).issues.some((i) => i.code === "SIN_EQUIVALENCIA"));
  let S = initialState(); let r = addIngredient(S.ref, { name: "A sint" }); const i1 = r.ingredient; r = addIngredient(r.ref, { name: "B sint" }); const i2 = r.ingredient;
  r = addMedicine(r.ref, { name: "Combo", ingredients: [{ ingredientId: i1.id }, { ingredientId: i2.id }] });
  r = addPresentation(r.ref, { medicineId: r.medicine.id, label: "Combo 1 vial", conversion: { mgPerUnit: 10, verified: true } });
  S = { ...S, ref: r.ref };
  assert.equal(engineCatalog(S).some((c) => c.id === r.presentation.id), false);
  assert.ok(readiness(S, r.presentation).issues.some((i) => i.code === "COMBINACION"));
});

test("equivalencia sin comprobar: se usa, marcada como pendiente", () => {
  let { S, pres } = withNewDrug({ verified: false });
  S = price(S, pres.id, {});
  const rd = readiness(S, pres, { asOf: "2026-06-01" });
  assert.equal(rd.ok, true); assert.ok(rd.issues.some((i) => i.code === "EQUIVALENCIA_SIN_COMPROBAR"));
  assert.equal(engineCatalog(S).find((c) => c.id === pres.id).status, "pendiente");
  S = { ...S, ref: setConversion(S.ref, pres.id, { mgPerUnit: 20, verified: true }) };
  assert.equal(engineCatalog(S).find((c) => c.id === pres.id).status, "verificado");
});

test("el catálogo heredado no cambia sin presentaciones del Catálogo (regresión)", () => {
  const S = initialState();
  assert.equal(engineCatalog(S).length, S.catalog.length);
});
