use std::env;
use std::path::PathBuf;
use std::process::ExitCode;

use optimizador_imagenes::{
    ahorro_porcentaje, dimension_objetivo, formato_bytes, listar_imagenes, optimizar_archivo,
    Opciones,
};

const AYUDA: &str = r#"Optimizador de imágenes de producto — HefestoTech

Uso:
  optimizador-imagenes <entrada> [--salida <dir>] [--lado-max <px>] [--calidad <1-100>] [--dry-run]

Opciones:
  --salida <dir>      Carpeta de destino (default: <entrada>/optimizadas)
  --lado-max <px>     Lado mayor máximo en píxeles (default: 1600)
  --calidad <1-100>   Calidad JPEG (default: 82; PNG siempre sin pérdida)
  --dry-run           Muestra qué haría sin escribir archivos
  -h, --help          Muestra esta ayuda

Procesa .jpg, .jpeg y .png de forma recursiva. Nunca amplía imágenes.
"#;

struct Config {
    entrada: PathBuf,
    salida: PathBuf,
    opciones: Opciones,
    dry_run: bool,
}

fn parsear_args(args: Vec<String>) -> Result<Option<Config>, String> {
    let mut entrada: Option<PathBuf> = None;
    let mut salida: Option<PathBuf> = None;
    let mut opciones = Opciones::default();
    let mut dry_run = false;
    let mut i = 0;

    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => return Ok(None),
            "--salida" => {
                i += 1;
                let valor = args.get(i).ok_or("Falta el valor de --salida")?;
                salida = Some(PathBuf::from(valor.as_str()));
            }
            "--lado-max" => {
                i += 1;
                let valor = args.get(i).ok_or("Falta el valor de --lado-max")?;
                opciones.lado_max = valor
                    .parse::<u32>()
                    .map_err(|_| format!("--lado-max inválido: {valor}"))?;
                if opciones.lado_max == 0 {
                    return Err("--lado-max debe ser mayor a 0".to_string());
                }
            }
            "--calidad" => {
                i += 1;
                let valor = args.get(i).ok_or("Falta el valor de --calidad")?;
                let calidad = valor
                    .parse::<u8>()
                    .map_err(|_| format!("--calidad inválida: {valor}"))?;
                if !(1..=100).contains(&calidad) {
                    return Err("--calidad debe estar entre 1 y 100".to_string());
                }
                opciones.calidad_jpeg = calidad;
            }
            "--dry-run" => dry_run = true,
            otro if otro.starts_with('-') => {
                return Err(format!("Opción desconocida: {otro}"));
            }
            otro => {
                if entrada.is_some() {
                    return Err(format!("Argumento de más: {otro}"));
                }
                entrada = Some(PathBuf::from(otro));
            }
        }
        i += 1;
    }

    let entrada = entrada.ok_or("Falta la carpeta de entrada")?;
    let salida = salida.unwrap_or_else(|| entrada.join("optimizadas"));
    Ok(Some(Config {
        entrada,
        salida,
        opciones,
        dry_run,
    }))
}

fn main() -> ExitCode {
    let config = match parsear_args(env::args().skip(1).collect()) {
        Ok(Some(config)) => config,
        Ok(None) => {
            println!("{AYUDA}");
            return ExitCode::SUCCESS;
        }
        Err(error) => {
            eprintln!("Error: {error}\n\n{AYUDA}");
            return ExitCode::from(2);
        }
    };

    match ejecutar(&config) {
        Ok(true) => ExitCode::FAILURE,
        Ok(false) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Error: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Devuelve `true` si hubo archivos con error.
fn ejecutar(config: &Config) -> Result<bool, String> {
    if !config.entrada.is_dir() {
        return Err(format!(
            "La entrada no es una carpeta: {}",
            config.entrada.display()
        ));
    }

    let imagenes = listar_imagenes(&config.entrada)?;
    if imagenes.is_empty() {
        println!("No se encontraron imágenes en {}", config.entrada.display());
        return Ok(false);
    }

    let mut errores = 0usize;
    let mut total_antes = 0u64;
    let mut total_despues = 0u64;
    let mut procesadas = 0usize;

    for origen in &imagenes {
        // No reprocesar la propia salida si está dentro de la entrada.
        if origen.starts_with(&config.salida) {
            continue;
        }
        let relativa = origen.strip_prefix(&config.entrada).unwrap_or(origen);
        let destino = config.salida.join(relativa);
        let etiqueta = relativa.display().to_string().replace('\\', "/");

        if config.dry_run {
            match image::image_dimensions(origen) {
                Ok((ancho, alto)) => {
                    let (nuevo_ancho, nuevo_alto) =
                        dimension_objetivo(ancho, alto, config.opciones.lado_max);
                    println!("[dry-run] {etiqueta}: {ancho}x{alto} → {nuevo_ancho}x{nuevo_alto}");
                }
                Err(error) => {
                    errores += 1;
                    eprintln!("✗ {etiqueta}: {error}");
                }
            }
            continue;
        }

        match optimizar_archivo(origen, &destino, &config.opciones) {
            Ok(resultado) => {
                procesadas += 1;
                total_antes += resultado.bytes_antes;
                total_despues += resultado.bytes_despues;
                let ahorro = ahorro_porcentaje(resultado.bytes_antes, resultado.bytes_despues);
                let detalle_ahorro = if ahorro > 0.0 {
                    format!("-{ahorro:.1} %")
                } else {
                    "sin cambios".to_string()
                };
                println!(
                    "✓ {etiqueta}: {}x{} → {}x{}  {} → {}  ({detalle_ahorro})",
                    resultado.ancho_antes,
                    resultado.alto_antes,
                    resultado.ancho_despues,
                    resultado.alto_despues,
                    formato_bytes(resultado.bytes_antes),
                    formato_bytes(resultado.bytes_despues),
                );
            }
            Err(error) => {
                errores += 1;
                eprintln!("✗ {etiqueta}: {error}");
            }
        }
    }

    if !config.dry_run {
        let ahorro = ahorro_porcentaje(total_antes, total_despues);
        let resumen_ahorro = if ahorro > 0.0 {
            format!("ahorro {ahorro:.1} %")
        } else {
            "sin cambios".to_string()
        };
        println!(
            "\nListo: {procesadas} imágenes · {} → {} ({resumen_ahorro}). Salida: {}",
            formato_bytes(total_antes),
            formato_bytes(total_despues),
            config.salida.display()
        );
    }

    if errores > 0 {
        eprintln!("\n{errores} archivo(s) con error.");
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsea_defaults() {
        let config = parsear_args(vec!["fotos".to_string()]).unwrap().unwrap();
        assert_eq!(config.entrada, PathBuf::from("fotos"));
        assert_eq!(config.salida, PathBuf::from("fotos").join("optimizadas"));
        assert_eq!(config.opciones.lado_max, 1600);
        assert_eq!(config.opciones.calidad_jpeg, 82);
        assert!(!config.dry_run);
    }

    #[test]
    fn parsea_todas_las_opciones() {
        let config = parsear_args(vec![
            "fotos".to_string(),
            "--salida".to_string(),
            "out".to_string(),
            "--lado-max".to_string(),
            "1200".to_string(),
            "--calidad".to_string(),
            "90".to_string(),
            "--dry-run".to_string(),
        ])
        .unwrap()
        .unwrap();
        assert_eq!(config.salida, PathBuf::from("out"));
        assert_eq!(config.opciones.lado_max, 1200);
        assert_eq!(config.opciones.calidad_jpeg, 90);
        assert!(config.dry_run);
    }

    #[test]
    fn rechaza_argumentos_invalidos() {
        assert!(parsear_args(vec![]).is_err());
        assert!(parsear_args(vec![
            "fotos".to_string(),
            "--lado-max".to_string(),
            "0".to_string()
        ])
        .is_err());
        assert!(parsear_args(vec![
            "fotos".to_string(),
            "--calidad".to_string(),
            "101".to_string()
        ])
        .is_err());
        assert!(parsear_args(vec!["fotos".to_string(), "--raro".to_string()]).is_err());
        assert!(parsear_args(vec!["a".to_string(), "b".to_string()]).is_err());
    }

    #[test]
    fn ayuda_no_es_error() {
        assert!(parsear_args(vec!["--help".to_string()]).unwrap().is_none());
    }
}
