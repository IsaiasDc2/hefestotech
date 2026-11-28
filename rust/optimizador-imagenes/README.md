# Optimizador de imágenes de producto (Rust)

Herramienta **de escritorio** para preparar las fotos de productos antes de
subirlas al admin de HefestoTech: redimensiona por lotes y recomprime sin
ampliar nunca una imagen. Convive con el resto del repo: no modifica el
frontend React, ni el backend FastAPI, ni la base de datos.

## ¿Por qué Rust acá?

El resto de la tienda está bien donde está (React + FastAPI + Supabase). Rust
aporta en un proceso por lotes, sin red y con archivos grandes: procesa cientos
de fotos rápido, con un único binario y sin instalar un runtime aparte.

## Uso

```bash
cd rust/optimizador-imagenes
cargo run --release -- "C:\fotos-productos" --salida "C:\fotos-optimizadas"
```

Opciones:

| Opción | Descripción | Default |
|---|---|---|
| `<entrada>` | Carpeta con las imágenes (recursiva) | — |
| `--salida <dir>` | Carpeta de destino | `<entrada>/optimizadas` |
| `--lado-max <px>` | Lado mayor máximo; no amplía imágenes chicas | `1600` |
| `--calidad <1-100>` | Calidad JPEG | `82` |
| `--dry-run` | Muestra qué haría, sin escribir nada | — |

Formatos: `.jpg`, `.jpeg` y `.png`. Los JPEG se recomprimen con la calidad
elegida y los PNG se guardan sin pérdida.

## Ejemplo de salida

```text
✓ placas/rtx-4060.jpg: 3200x1600 → 1600x800  2.4 MB → 410.2 KB  (-83.3 %)
✓ monitores/27.png: 2560x1440 → 1600x900  3.1 MB → 2.2 MB  (-29.0 %)

Listo: 2 imágenes · 5.5 MB → 2.6 MB (ahorro 52.7 %). Salida: C:\fotos-optimizadas
```

## Desarrollo

```bash
cd rust/optimizador-imagenes
cargo test
cargo build --release
```

El binario queda en `target/release/optimizador-imagenes(.exe)`.
