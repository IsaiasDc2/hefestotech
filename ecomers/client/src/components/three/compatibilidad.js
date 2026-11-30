// Detección de capacidades para el showroom 3D. Se llama una sola vez al
// importar la página (ruta lazy), nunca durante un render de React.

export function hayWebGL() {
  if (typeof document === "undefined") return false;
  try {
    const lienzo = document.createElement("canvas");
    return Boolean(
      lienzo.getContext("webgl2") ||
        lienzo.getContext("webgl") ||
        lienzo.getContext("experimental-webgl")
    );
  } catch {
    return false;
  }
}

export function prefiereMovimientoReducido() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
