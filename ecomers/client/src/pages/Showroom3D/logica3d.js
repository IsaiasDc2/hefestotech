// Cálculos del showroom 3D. Funciones puras: se testean en Node sin WebGL
// y sin React, y las usa la escena para ubicar islas y productos.

import { CATEGORIAS } from "../../constants/categorias";

export const MAX_PRODUCTOS_POR_ISLA = 3;
export const RADIO_SHOWROOM = 11;

/**
 * Agrupa el catálogo real por categoría, en el orden de CATEGORIAS y sin
 * inventar categorías: solo aparecen las que tienen productos. Cada isla
 * muestra como máximo MAX_PRODUCTOS_POR_ISLA productos (los primeros).
 */
export function islasDesdeCatalogo(productos, maximos = MAX_PRODUCTOS_POR_ISLA) {
  const porDb = new Map();
  for (const producto of productos ?? []) {
    const db = String(producto?.categoria ?? "").trim();
    if (!db) continue;
    if (!porDb.has(db)) porDb.set(db, []);
    const lista = porDb.get(db);
    if (lista.length < maximos) lista.push(producto);
  }

  return CATEGORIAS.filter((c) => porDb.has(c.db)).map((c, indice) => ({
    slug: c.slug,
    db: c.db,
    indice,
    productos: porDb.get(c.db),
  }));
}

/** Ángulo de una isla alrededor del centro (radianes). */
export function anguloIsla(indice, total) {
  if (!total || total <= 0) return 0;
  return (indice * Math.PI * 2) / total;
}

/** Posición [x, y, z] de una isla en el anillo. */
export function posicionIsla(indice, total, radio = RADIO_SHOWROOM) {
  const angulo = anguloIsla(indice, total);
  return [Math.sin(angulo) * radio, 0, Math.cos(angulo) * radio];
}

/**
 * Rotación del anillo para que la isla `indice` quede de frente a la cámara.
 * Se usa con interpolación suave en useFrame.
 */
export function rotacionParaEnfocar(indice, total) {
  return -anguloIsla(indice, total);
}

/** Índice con envoltura para la navegación con flechas. */
export function indiceConEnvoltura(indice, total, paso = 1) {
  if (!total || total <= 0) return 0;
  return ((indice + paso) % total + total) % total;
}

/** Normaliza la distancia angular más corta entre dos ángulos (radianes). */
export function diferenciaAngular(desde, hasta) {
  const vuelta = Math.PI * 2;
  let d = ((hasta - desde) % vuelta + vuelta) % vuelta;
  if (d > Math.PI) d -= vuelta;
  return d;
}
