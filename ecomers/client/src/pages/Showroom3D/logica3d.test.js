import { describe, expect, test } from "vitest";
import catalogo from "../../demo/catalogo.json";
import {
  MAX_PRODUCTOS_POR_ISLA,
  RADIO_SHOWROOM,
  anguloIsla,
  diferenciaAngular,
  indiceConEnvoltura,
  islasDesdeCatalogo,
  posicionIsla,
  rotacionParaEnfocar,
} from "./logica3d";

describe("showroom 3D: lógica del anillo", () => {
  test("arma islas solo con categorías del catálogo real", () => {
    const islas = islasDesdeCatalogo(catalogo.productos);
    expect(islas.length).toBeGreaterThan(0);
    expect(islas.length).toBeLessThanOrEqual(19);
    const dbs = new Set(catalogo.productos.map((p) => p.categoria).filter(Boolean));
    for (const isla of islas) expect(dbs.has(isla.db)).toBe(true);
    for (const isla of islas) expect(isla.productos.length).toBeGreaterThan(0);
  });

  test("limita los productos por isla sin perder el orden", () => {
    const productos = Array.from({ length: 8 }, (_, i) => ({ categoria: "Procesador", id: i }));
    const [isla] = islasDesdeCatalogo(productos, 3);
    expect(isla.productos.map((p) => p.id)).toEqual([0, 1, 2]);
    expect(MAX_PRODUCTOS_POR_ISLA).toBe(3);
  });

  test("ignora productos sin categoría y catálogos vacíos", () => {
    expect(islasDesdeCatalogo([{ nombre: "sin categoría" }])).toEqual([]);
    expect(islasDesdeCatalogo(null)).toEqual([]);
    expect(islasDesdeCatalogo(undefined)).toEqual([]);
  });

  test("el índice de cada isla es correlativo", () => {
    const islas = islasDesdeCatalogo(catalogo.productos);
    expect(islas.map((i) => i.indice)).toEqual(islas.map((_, n) => n));
  });

  test("las posiciones quedan sobre el radio y en ángulos repartidos", () => {
    const total = 4;
    const [x0, y0, z0] = posicionIsla(0, total);
    expect(x0).toBeCloseTo(0);
    expect(z0).toBeCloseTo(RADIO_SHOWROOM);
    expect(y0).toBe(0);
    expect(Math.hypot(x0, z0)).toBeCloseTo(RADIO_SHOWROOM);

    const [x1, , z1] = posicionIsla(1, total);
    expect(x1).toBeCloseTo(RADIO_SHOWROOM);
    expect(z1).toBeCloseTo(0);
    expect(anguloIsla(2, total)).toBeCloseTo(Math.PI);
  });

  test("enfocar invierte el ángulo de la isla", () => {
    expect(rotacionParaEnfocar(0, 8)).toBeCloseTo(0);
    expect(rotacionParaEnfocar(2, 8)).toBeCloseTo(-anguloIsla(2, 8));
  });

  test("la navegación con flechas envuelve en ambos sentidos", () => {
    expect(indiceConEnvoltura(0, 3, -1)).toBe(2);
    expect(indiceConEnvoltura(2, 3, 1)).toBe(0);
    expect(indiceConEnvoltura(1, 3, 0)).toBe(1);
    expect(indiceConEnvoltura(0, 0)).toBe(0);
  });

  test("la diferencia angular elige el camino corto", () => {
    expect(diferenciaAngular(0, Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(diferenciaAngular(0, (3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2);
    expect(diferenciaAngular(Math.PI, Math.PI)).toBeCloseTo(0);
  });
});
