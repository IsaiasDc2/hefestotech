import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import Escena3D from "../../components/three/Escena3D";
import {
  hayWebGL,
  prefiereMovimientoReducido,
} from "../../components/three/compatibilidad";
import { linkCategoria, nombreCategoria } from "../../constants/categorias";
import useCatalogo from "../../hooks/useCatalogo";
import useIdiomaStore, { t } from "../../store/idiomaStore";
import { formatearPesos } from "../../utils/dinero";
import { indiceConEnvoltura, islasDesdeCatalogo } from "./logica3d";
import "./Showroom3D.css";

// Se calcula una sola vez al importar la página (ruta lazy): ni la escena
// ni el React Compiler hacen trabajo con el DOM durante el render.
const HAY_WEBGL = hayWebGL();
const MOVIMIENTO_REDUCIDO = prefiereMovimientoReducido();

export default function Showroom3D() {
  const idioma = useIdiomaStore((s) => s.idioma);
  const navigate = useNavigate();
  const { productos, cargando, error, reintentar } = useCatalogo();
  const [indiceActivo, setIndiceActivo] = useState(-1);
  const [consulta, setConsulta] = useState("");

  const islas = useMemo(() => {
    const q = consulta.trim().toLocaleLowerCase("es");
    const visibles = q
      ? productos.filter((p) =>
          `${p.nombre ?? ""} ${p.marca ?? ""} ${p.categoria ?? ""}`
            .toLocaleLowerCase("es")
            .includes(q)
        )
      : productos;
    return islasDesdeCatalogo(visibles);
  }, [productos, consulta]);

  const indice = indiceActivo >= islas.length ? -1 : indiceActivo;
  const islaActiva = indice >= 0 ? islas[indice] : null;

  const alSeleccionar = useCallback((valor) => setIndiceActivo(valor), []);
  const alElegirProducto = useCallback(
    (id) => navigate(`/producto/${id}`),
    [navigate]
  );

  // Flechas para recorrer el anillo; Escape vuelve a la vista general.
  useEffect(() => {
    const alTeclado = (evento) => {
      const destino = evento.target;
      if (
        destino instanceof HTMLElement &&
        ["INPUT", "TEXTAREA", "SELECT"].includes(destino.tagName)
      ) {
        return;
      }
      if (evento.key === "ArrowRight" || evento.key === "ArrowLeft") {
        evento.preventDefault();
        const paso = evento.key === "ArrowRight" ? 1 : -1;
        setIndiceActivo((actual) =>
          indiceConEnvoltura(actual < 0 ? 0 : actual, islas.length, paso)
        );
      } else if (evento.key === "Escape") {
        setIndiceActivo(-1);
      }
    };
    window.addEventListener("keydown", alTeclado);
    return () => window.removeEventListener("keydown", alTeclado);
  }, [islas.length]);

  const rotar = useCallback(
    (paso) =>
      setIndiceActivo((actual) =>
        indiceConEnvolturaSeguro(actual, islas.length, paso)
      ),
    [islas.length]
  );

  const listaCategorias = useMemo(
    () =>
      islas.map((isla) => ({
        ...isla,
        nombre: nombreCategoria(
          { slug: isla.slug, label: isla.db },
          idioma
        ),
      })),
    [islas, idioma]
  );

  return (
    <div className="v3d">
      <header className="v3d-cabecera contenedor">
        <p className="v3d-kicker">{t(idioma, "three.kicker")}</p>
        <h1>{t(idioma, "three.titulo")}</h1>
        <p className="v3d-bajada">{t(idioma, "three.bajada")}</p>
        <p className="v3d-ayuda">{t(idioma, "three.ayuda")}</p>
      </header>

      <div className="v3d-barra contenedor">
        <label className="v3d-buscar">
          <span className="sr-only">{t(idioma, "three.buscarAria")}</span>
          <input
            type="search"
            value={consulta}
            onChange={(e) => setConsulta(e.target.value)}
            placeholder={t(idioma, "three.buscarPh")}
          />
        </label>
        <div className="v3d-controles" role="group" aria-label={t(idioma, "three.controles")}>
          <button
            type="button"
            className="v3d-btn"
            onClick={() => rotar(-1)}
            aria-label={t(idioma, "three.anterior")}
          >
            ←
          </button>
          <button
            type="button"
            className="v3d-btn"
            onClick={() => rotar(1)}
            aria-label={t(idioma, "three.siguiente")}
          >
            →
          </button>
          <button
            type="button"
            className={`v3d-btn v3d-btn--principal${indice < 0 ? " activo" : ""}`}
            onClick={() => setIndiceActivo(-1)}
          >
            {t(idioma, "three.general")}
          </button>
          <Link to="/productos" className="v3d-btn">
            {t(idioma, "three.catalogo")}
          </Link>
        </div>
      </div>

      <div className="v3d-marco">
        {cargando ? (
          <p className="v3d-estado" role="status">
            {t(idioma, "three.cargando")}
          </p>
        ) : error ? (
          <div className="v3d-estado" role="alert">
            <p>{t(idioma, "three.error")}</p>
            <button type="button" className="btn-primary" onClick={reintentar}>
              {t(idioma, "three.reintentar")}
            </button>
          </div>
        ) : islas.length === 0 ? (
          <p className="v3d-estado" role="status">
            {t(idioma, "three.vacio")}
          </p>
        ) : HAY_WEBGL ? (
          <Escena3D
            islas={islas}
            indiceActivo={indice}
            alSeleccionar={alSeleccionar}
            alElegirProducto={alElegirProducto}
            reducido={MOVIMIENTO_REDUCIDO}
          />
        ) : (
          <div className="v3d-estado" role="status">
            <p>{t(idioma, "three.sinWebGL")}</p>
            <p className="v3d-estado-suave">{t(idioma, "three.sinWebGLT")}</p>
          </div>
        )}

        {HAY_WEBGL && !cargando && !error && islas.length > 0 && (
          <>
            <p className="v3d-pista" aria-hidden="true">
              {t(idioma, "three.controlesPista")}
            </p>
            <p className="v3d-aviso-formas">{t(idioma, "three.avisoFormas")}</p>
          </>
        )}
      </div>

      {islaActiva && (
        <section className="v3d-panel contenedor" aria-live="polite">
          <div className="v3d-panel-cabecera">
            <div>
              <p className="v3d-panel-kicker">{t(idioma, "three.seleccion")}</p>
              <h2>
                {nombreCategoria({ slug: islaActiva.slug, label: islaActiva.db }, idioma)}
              </h2>
            </div>
            <Link className="btn-primary" to={linkCategoria(islaActiva.slug)}>
              {t(idioma, "three.verCategoria")} →
            </Link>
          </div>
          <ul className="v3d-panel-productos">
            {islaActiva.productos.map((producto) => (
              <li key={producto.id}>
                <Link to={`/producto/${producto.id}`}>
                  <strong>{producto.nombre}</strong>
                  <span>
                    {Number(producto.precio_con_descuento ?? producto.precio ?? 0) > 0
                      ? formatearPesos(
                          Number(producto.precio_con_descuento ?? producto.precio)
                        )
                      : t(idioma, "three.sinPrecio")}
                  </span>
                  <em aria-hidden="true">↗</em>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="v3d-lista contenedor">
        <h2>{t(idioma, "three.lista")}</h2>
        <p>{t(idioma, "three.listaT")}</p>
        <div className="v3d-lista-grid">
          {listaCategorias.map((isla) => (
            <div key={isla.slug} className="v3d-lista-isla">
              <button
                type="button"
                onClick={() => setIndiceActivo(isla.indice)}
                className={isla.indice === indice ? "activo" : undefined}
              >
                {isla.nombre} <small>{isla.productos.length}</small>
              </button>
              <ul>
                {isla.productos.map((producto) => (
                  <li key={producto.id}>
                    <Link to={`/producto/${producto.id}`}>{producto.nombre}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

// Envueltura con arreglo vacío: la vista general (-1) arranca en la primera
// isla; el resto usa la misma lógica testeada del anillo.
function indiceConEnvolturaSeguro(actual, total, paso) {
  if (total <= 0) return -1;
  return indiceConEnvoltura(actual < 0 ? (paso > 0 ? -1 : 0) : actual, total, paso);
}
