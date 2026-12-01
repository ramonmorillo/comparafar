// Puente entre el Catálogo de medicamentos (CIMA / alta manual) + Costes y el motor de esquemas
// (Calculadora, Comparador, Esquemas, Agenda, Panel, Informes), que solo conocía el catálogo heredado del Excel (catalog[]).
// Puro: no modifica el estado. El catálogo heredado se devuelve tal cual; se le AÑADEN entradas derivadas («ref»), una por
// presentación del Catálogo que cumpla las condiciones de uso. Reglas:
//  - Un solo principio activo (las combinaciones a dosis fija no se pueden asignar a un fármaco de un esquema).
//  - Equivalencia mg por unidad > 0 (comprobada o no; si no está comprobada, la entrada queda «pendiente» como el Excel).
//  - Precios: solo versiones GENERALES (sin centro y condición «general») y no anuladas, convertidas a precio por unidad
//    de dispensación (vial/comprimido) y sin IVA cuando el origen lo indica (unitPrice). Las condiciones comerciales
//    diferenciadas nunca entran en el motor de esquemas (igual que no se reflejan en el historial heredado).
//  - Código de fármaco en el esquema: el código heredado si el principio activo es del Excel («legacy:bort» → «bort»);
//    si no, el id del principio activo del Catálogo («PA-…»).
import { DRUGS } from "./data.js";
import { ensureRef } from "./refcatalog.js";
import { versionsFor, unitPrice, isCommercialVersion } from "./pricing.js";
import { UNITS_PER_EUR } from "./money.js";

export const drugCodeOf = (ingredientId) => (String(ingredientId || "").startsWith("legacy:") ? ingredientId.slice(7) : ingredientId);
export const ingredientIdOf = (drug) => (DRUGS[drug] ? "legacy:" + drug : drug);

const medsById = (ref) => Object.fromEntries(ref.medicines.map((m) => [m.id, m]));

// Estado de uso de una presentación del Catálogo en los cálculos. Devuelve { ok, drug, issues:[{code,text}] }.
export function readiness(S, p, { asOf = new Date().toISOString().slice(0, 10) } = {}) {
  const ref = ensureRef(S.ref); const med = medsById(ref)[p.medicineId] || {};
  const issues = [];
  if (p.archived || med.archived) issues.push({ code: "ARCHIVADA", text: "Archivada" });
  const ings = med.ingredients || [];
  if (ings.length !== 1) issues.push({ code: "COMBINACION", text: ings.length ? "Combinación de varios principios activos: no se puede usar en esquemas" : "Medicamento sin principio activo" });
  if (!(p.conversion && p.conversion.mgPerUnit > 0)) issues.push({ code: "SIN_EQUIVALENCIA", text: "Falta la equivalencia mg por unidad" });
  else if (!p.conversion.verified) issues.push({ code: "EQUIVALENCIA_SIN_COMPROBAR", text: "Equivalencia sin comprobar (se usa, marcada como pendiente)", soft: true });
  const general = versionsFor(S, p.id).filter((v) => !isCommercialVersion(v));
  const hasNow = general.some((v) => (v.from || "0000") <= asOf && (!v.to || v.to >= asOf));
  if (!general.length) issues.push({ code: "SIN_PRECIO", text: "Sin precio general en Costes" });
  else if (!hasNow) issues.push({ code: "SIN_PRECIO_VIGENTE", text: "Sin precio general vigente hoy" });
  return { ok: !issues.some((i) => !i.soft), drug: ings.length === 1 ? drugCodeOf(ings[0].ingredientId) : null, issues };
}

// Historial de precios por unidad de dispensación a partir de las versiones generales de Costes.
function historyFrom(S, presId) {
  const out = [];
  for (const v of versionsFor(S, presId)) {
    if (v.voided || isCommercialVersion(v)) continue;
    const up = unitPrice(v, { vat: "sin_iva" });
    if (up.error || !(up.units > 0)) continue;
    out.push({ price: up.units / UNITS_PER_EUR, from: v.from || null, to: v.to || null, source: v.source || "", type: v.priceType || "Costes", note: v.note || "", versionId: v.id });
  }
  return out.sort((a, b) => (a.from || "").localeCompare(b.from || ""));
}

// Entradas derivadas del Catálogo con la misma forma que catalog[] (lo que espera el motor).
export function refEngineEntries(S) {
  const ref = ensureRef(S.ref); const meds = medsById(ref); const out = [];
  for (const p of ref.presentations) {
    const med = meds[p.medicineId];
    if (!med || p.archived || med.archived) continue;
    if (!med.ingredients || med.ingredients.length !== 1) continue;
    if (!(p.conversion && p.conversion.mgPerUnit > 0)) continue;
    out.push({
      id: p.id, drug: drugCodeOf(med.ingredients[0].ingredientId), label: p.label, mg: p.conversion.mgPerUnit,
      unit: (p.content && p.content.unit) || (p.oral ? "unidad" : "vial"), oral: !!p.oral, route: p.oral ? "oral" : "parenteral",
      center: "", excelCell: "Catálogo de medicamentos" + (p.cn ? " · CN " + p.cn : ""), status: p.conversion.verified ? "verificado" : "pendiente",
      history: historyFrom(S, p.id), archived: false, origin: "ref", medicineName: med.name,
    });
  }
  return out;
}

// Catálogo que usa el motor: heredado + derivado. Se memoriza por identidad de los tres trozos de estado.
let memo = { c: null, r: null, v: null, out: null };
export function engineCatalog(S) {
  if (memo.out && memo.c === S.catalog && memo.r === S.ref && memo.v === S.priceVersions) return memo.out;
  const out = [...(S.catalog || []), ...refEngineEntries(S)];
  memo = { c: S.catalog, r: S.ref, v: S.priceVersions, out };
  return out;
}

// Fármacos disponibles en el editor de esquemas: los del Excel + los principios activos del Catálogo con alguna presentación
// de un solo principio activo (aunque aún no tenga precio: el esquema se puede definir y el motor avisará «sin precio»).
export function engineDrugs(S) {
  const ref = ensureRef(S.ref); const meds = medsById(ref);
  const list = Object.entries(DRUGS).map(([code, name]) => ({ code, name, origin: "excel" }));
  const seen = new Set(list.map((d) => d.code));
  for (const p of ref.presentations) {
    const med = meds[p.medicineId];
    if (!med || p.archived || med.archived || !med.ingredients || med.ingredients.length !== 1) continue;
    const code = drugCodeOf(med.ingredients[0].ingredientId);
    if (seen.has(code)) continue;
    const ing = ref.ingredients.find((i) => i.id === code);
    seen.add(code); list.push({ code, name: ing ? ing.name : med.name, origin: "catalogo" });
  }
  return list;
}
export const drugNameMap = (S) => Object.fromEntries(engineDrugs(S).map((d) => [d.code, d.name]));
