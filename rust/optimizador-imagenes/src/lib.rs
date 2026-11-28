//! Núcleo del optimizador: decisiones puras (tamaño, formato, reporte) y
//! optimización de un archivo. Sin red, sin base de datos y sin tocar el
//! código de la tienda: es una herramienta de escritorio que convive con el
//! resto del repo.

use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::imageops::FilterType;
use image::{ExtendedColorType, GenericImageView, ImageEncoder, ImageReader};

/// Extensiones que procesamos (minúsculas, sin punto).
pub const EXTENSIONES: [&str; 3] = ["jpg", "jpeg", "png"];

/// Formato de salida: conserva el del archivo original.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Formato {
    Jpeg,
    Png,
}

impl Formato {
    pub fn desde_ruta(ruta: &Path) -> Option<Self> {
        match extension(ruta)?.as_str() {
            "jpg" | "jpeg" => Some(Self::Jpeg),
            "png" => Some(Self::Png),
            _ => None,
        }
    }
}

/// Extensión en minúsculas, si existe.
pub fn extension(ruta: &Path) -> Option<String> {
    ruta.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
}

/// ¿La ruta tiene una extensión de imagen soportada?
pub fn es_imagen(ruta: &Path) -> bool {
    Formato::desde_ruta(ruta).is_some()
}

/// Tamaño destino: encaja la imagen en un cuadrado de `lado_max` sin
/// ampliarla nunca (una foto chica se deja como está).
pub fn dimension_objetivo(ancho: u32, alto: u32, lado_max: u32) -> (u32, u32) {
    let mayor = ancho.max(alto);
    if mayor == 0 || lado_max == 0 || mayor <= lado_max {
        return (ancho, alto);
    }
    let factor = lado_max as f64 / mayor as f64;
    let nuevo_ancho = ((ancho as f64 * factor).round() as u32).max(1);
    let nuevo_alto = ((alto as f64 * factor).round() as u32).max(1);
    (nuevo_ancho, nuevo_alto)
}

/// Formatea bytes para el reporte (B, KB, MB).
pub fn formato_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

/// Porcentaje de ahorro (0 si no había nada que ahorrar).
pub fn ahorro_porcentaje(antes: u64, despues: u64) -> f64 {
    if antes == 0 || despues >= antes {
        0.0
    } else {
        (antes - despues) as f64 * 100.0 / antes as f64
    }
}

/// ¿Conviene conservar el archivo original? Solo si no hubo que
/// redimensionar y la recomposición no ahorra bytes.
pub fn conservar_original(hubo_redimension: bool, bytes_antes: u64, bytes_despues: u64) -> bool {
    !hubo_redimension && bytes_despues >= bytes_antes
}

/// Opciones de optimización.
#[derive(Clone, Copy, Debug)]
pub struct Opciones {
    pub lado_max: u32,
    pub calidad_jpeg: u8,
}

impl Default for Opciones {
    fn default() -> Self {
        Self {
            lado_max: 1600,
            calidad_jpeg: 82,
        }
    }
}

/// Resultado de optimizar un archivo.
#[derive(Debug)]
pub struct ResultadoArchivo {
    pub origen: PathBuf,
    pub destino: PathBuf,
    pub ancho_antes: u32,
    pub alto_antes: u32,
    pub ancho_despues: u32,
    pub alto_despues: u32,
    pub bytes_antes: u64,
    pub bytes_despues: u64,
}

/// Optimiza una imagen y la escribe en `destino` (creando carpetas si hace
/// falta). Conserva el formato original: JPEG con calidad configurable y PNG
/// sin pérdida.
pub fn optimizar_archivo(
    origen: &Path,
    destino: &Path,
    opciones: &Opciones,
) -> Result<ResultadoArchivo, String> {
    let formato = Formato::desde_ruta(origen)
        .ok_or_else(|| format!("Extensión no soportada: {}", origen.display()))?;

    let lector = ImageReader::open(origen)
        .map_err(|e| format!("No se pudo abrir {}: {e}", origen.display()))?
        .with_guessed_format()
        .map_err(|e| {
            format!(
                "No se pudo detectar el formato de {}: {e}",
                origen.display()
            )
        })?;
    let imagen = lector
        .decode()
        .map_err(|e| format!("No se pudo decodificar {}: {e}", origen.display()))?;

    let (ancho_antes, alto_antes) = imagen.dimensions();
    let (ancho_despues, alto_despues) =
        dimension_objetivo(ancho_antes, alto_antes, opciones.lado_max);
    let hubo_redimension = (ancho_despues, alto_despues) != (ancho_antes, alto_antes);

    let redimensionada = if hubo_redimension {
        imagen.resize_exact(ancho_despues, alto_despues, FilterType::Lanczos3)
    } else {
        imagen
    };

    if let Some(padre) = destino.parent() {
        fs::create_dir_all(padre)
            .map_err(|e| format!("No se pudo crear {}: {e}", padre.display()))?;
    }
    let archivo = File::create(destino)
        .map_err(|e| format!("No se pudo crear {}: {e}", destino.display()))?;
    let mut escritor = BufWriter::new(archivo);

    match formato {
        Formato::Jpeg => {
            let rgb = redimensionada.to_rgb8();
            JpegEncoder::new_with_quality(&mut escritor, opciones.calidad_jpeg)
                .write_image(
                    rgb.as_raw(),
                    ancho_despues,
                    alto_despues,
                    ExtendedColorType::Rgb8,
                )
                .map_err(|e| format!("No se pudo guardar {}: {e}", destino.display()))?;
        }
        Formato::Png => {
            let rgba = redimensionada.to_rgba8();
            PngEncoder::new(&mut escritor)
                .write_image(
                    rgba.as_raw(),
                    ancho_despues,
                    alto_despues,
                    ExtendedColorType::Rgba8,
                )
                .map_err(|e| format!("No se pudo guardar {}: {e}", destino.display()))?;
        }
    }
    escritor
        .flush()
        .map_err(|e| format!("No se pudo escribir {}: {e}", destino.display()))?;

    let bytes_antes = fs::metadata(origen).map(|m| m.len()).unwrap_or(0);
    let mut bytes_despues = fs::metadata(destino).map(|m| m.len()).unwrap_or(0);

    // Si no hubo que redimensionar y recomprimir no ahorra bytes, se conserva
    // el original tal cual: la herramienta nunca empeora una imagen.
    if conservar_original(hubo_redimension, bytes_antes, bytes_despues) {
        fs::copy(origen, destino)
            .map_err(|e| format!("No se pudo copiar {}: {e}", origen.display()))?;
        bytes_despues = bytes_antes;
    }

    Ok(ResultadoArchivo {
        origen: origen.to_path_buf(),
        destino: destino.to_path_buf(),
        ancho_antes,
        alto_antes,
        ancho_despues,
        alto_despues,
        bytes_antes,
        bytes_despues,
    })
}

/// Lista recursiva de imágenes bajo `dir`, en orden estable.
pub fn listar_imagenes(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut salida = Vec::new();
    listar_recursivo(dir, &mut salida)?;
    salida.sort();
    Ok(salida)
}

fn listar_recursivo(dir: &Path, salida: &mut Vec<PathBuf>) -> Result<(), String> {
    let entradas =
        fs::read_dir(dir).map_err(|e| format!("No se pudo leer {}: {e}", dir.display()))?;
    for entrada in entradas {
        let entrada = entrada.map_err(|e| format!("Error leyendo {}: {e}", dir.display()))?;
        let ruta = entrada.path();
        if ruta.is_dir() {
            listar_recursivo(&ruta, salida)?;
        } else if es_imagen(&ruta) {
            salida.push(ruta);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_amplia_imagenes_chicas() {
        assert_eq!(dimension_objetivo(800, 600, 1600), (800, 600));
        assert_eq!(dimension_objetivo(1600, 900, 1600), (1600, 900));
    }

    #[test]
    fn escala_apaisada() {
        assert_eq!(dimension_objetivo(3200, 1600, 1600), (1600, 800));
    }

    #[test]
    fn escala_vertical() {
        assert_eq!(dimension_objetivo(1200, 2400, 1600), (800, 1600));
    }

    #[test]
    fn escala_cuadrada() {
        assert_eq!(dimension_objetivo(4000, 4000, 2000), (2000, 2000));
    }

    #[test]
    fn casos_borde_de_dimension() {
        assert_eq!(dimension_objetivo(0, 0, 1600), (0, 0));
        assert_eq!(dimension_objetivo(10, 10, 0), (10, 10));
        assert_eq!(dimension_objetivo(3, 1, 2), (2, 1));
    }

    #[test]
    fn detecta_formatos() {
        assert_eq!(
            Formato::desde_ruta(Path::new("foto.JPG")),
            Some(Formato::Jpeg)
        );
        assert_eq!(
            Formato::desde_ruta(Path::new("foto.jpeg")),
            Some(Formato::Jpeg)
        );
        assert_eq!(
            Formato::desde_ruta(Path::new("foto.png")),
            Some(Formato::Png)
        );
        assert_eq!(Formato::desde_ruta(Path::new("leeme.txt")), None);
        assert_eq!(Formato::desde_ruta(Path::new("sin_extension")), None);
    }

    #[test]
    fn formatea_bytes() {
        assert_eq!(formato_bytes(900), "900 B");
        assert_eq!(formato_bytes(2048), "2.0 KB");
        assert_eq!(formato_bytes(3 * 1024 * 1024), "3.0 MB");
    }

    #[test]
    fn calcula_ahorro() {
        assert_eq!(ahorro_porcentaje(1000, 250), 75.0);
        assert_eq!(ahorro_porcentaje(1000, 1200), 0.0);
        assert_eq!(ahorro_porcentaje(0, 10), 0.0);
    }

    #[test]
    fn conserva_el_original_si_recomprimir_no_ahorra() {
        assert!(conservar_original(false, 1000, 1000));
        assert!(conservar_original(false, 1000, 1200));
        assert!(!conservar_original(false, 1000, 900));
        assert!(!conservar_original(true, 1000, 1200));
    }

    #[test]
    fn optimiza_png_y_crea_el_destino() {
        let base = std::env::temp_dir().join(format!("ht-opt-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let origen = base.join("entrada.png");
        let imagen = image::RgbaImage::from_pixel(300, 150, image::Rgba([200, 30, 30, 255]));
        imagen.save(&origen).unwrap();

        let destino = base.join("salida").join("entrada.png");
        let resultado = optimizar_archivo(
            &origen,
            &destino,
            &Opciones {
                lado_max: 100,
                calidad_jpeg: 80,
            },
        )
        .unwrap();

        assert_eq!((resultado.ancho_despues, resultado.alto_despues), (100, 50));
        assert!(destino.exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn lista_imagenes_recursivo_y_ordenado() {
        let base = std::env::temp_dir().join(format!("ht-opt-lista-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::write(base.join("b.txt"), b"no soy imagen").unwrap();
        image::RgbaImage::from_pixel(2, 2, image::Rgba([0, 0, 0, 255]))
            .save(base.join("sub").join("a.png"))
            .unwrap();

        let imagenes = listar_imagenes(&base).unwrap();
        assert_eq!(imagenes.len(), 1);
        assert!(imagenes[0].ends_with(Path::new("sub").join("a.png")));

        let _ = fs::remove_dir_all(&base);
    }
}
