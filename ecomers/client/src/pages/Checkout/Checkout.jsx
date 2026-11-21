import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { FaLock, FaCircleCheck, FaTriangleExclamation } from "react-icons/fa6";
import Marca from "../../components/brand/Marca";
import useIdiomaStore, { t } from "../../store/idiomaStore";
import { crearCheckout, obtenerCuotas, obtenerEstadoCheckout } from "../../services/orderService";
import useCartStore from "../../store/cartStore";
import useAuthStore from "../../store/authStore";
import { esUrlMP } from "../../utils/mercadoPago";
import { traducirError } from "../../utils/errores";
import { leerCp } from "../../utils/codigoPostal";
import { COSTO_ENVIO_ESTANDAR, COSTO_ENVIO_EXPRESS, UMBRAL_ENVIO_GRATIS, costoEnvio } from "../../constants/politicas";
import logoMP from "../../assets/mercadopago.svg";
import CamionEnvio from "../../components/ui/CamionEnvio";
import CompraExitosa from "../../components/ui/CompraExitosa";
import "./Checkout.css";

// Estimación SOLO para mostrar en pantalla. El total que se cobra lo
// calcula el servidor (POST /api/checkout/crear) desde precios/stock de
// la DB: el front envía únicamente producto_id + cantidad.
const unitarioEstimado = (item) =>
  Number(item.precio_con_descuento ?? item.precio ?? 0);

const pesos = (v) => `$${Number(v ?? 0).toLocaleString("es-AR")}`;

const RESPALDO_CARRITO = "ck_carrito_respaldo";

const nuevaClaveIdem = () =>
  globalThis.crypto?.randomUUID?.() ??
  `ck-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

// Al volver de MP: si la compra no se concretó, el carrito vuelve tal cual
// estaba (se vació antes de redirigir). Si se pagó, el respaldo se descarta.
function resolverRespaldo(estado, pagoUrl) {
  try {
    if (estado === "pagada") {
      sessionStorage.removeItem(RESPALDO_CARRITO);
      return false;
    }
    if (estado !== "cancelada" && pagoUrl !== "fallo") return false;
    const crudo = sessionStorage.getItem(RESPALDO_CARRITO);
    const { carrito, restaurarCarrito } = useCartStore.getState();
    if (!crudo || carrito.length > 0) return false;
    restaurarCarrito(JSON.parse(crudo));
    sessionStorage.removeItem(RESPALDO_CARRITO);
    return true;
  } catch {
    // Respaldo ilegible o storage bloqueado: el carrito queda como está.
    return false;
  }
}

function Checkout({ carrito = [], vaciarCarrito }) {
  const idioma = useIdiomaStore((s) => s.idioma);
  // Clave de idempotencia: una por intento de compra en esta pantalla. Si la
  // red reintenta el envío, el servidor reutiliza la orden (no duplica).
  const [idem] = useState(nuevaClaveIdem);
  const enviandoRef = useRef(false);
  const ESTADO_TXT = {
    pendiente: t(idioma, "chk.pendiente"),
    pagada: t(idioma, "chk.pagada"),
    preparacion: t(idioma, "chk.preparacion"),
    enviada: t(idioma, "chk.enviada"),
    entregada: t(idioma, "chk.entregada"),
    cancelada: t(idioma, "chk.cancelada"),
    reembolsada: t(idioma, "chk.reembolsada"),
  };
  const [params] = useSearchParams();
  const ordenIdUrl = params.get("orden_id") || "";
  const pagoUrl = params.get("pago") || "";

  const [nombre, setNombre] = useState("");
  const [email, setEmail] = useState("");
  const [direccion, setDireccion] = useState("");
  const [ciudad, setCiudad] = useState("");
  const [codigoPostal, setCodigoPostal] = useState(leerCp);
  const [envio, setEnvio] = useState("estandar");
  const [cupon, setCupon] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [pasoPago, setPasoPago] = useState("");
  const [acepto, setAcepto] = useState(false);
  const [error, setError] = useState("");
  const [consulta, setConsulta] = useState({ id: "", orden: null, error: "", restaurado: false });
  const [cuotas, setCuotas] = useState([]);

  // Con sesión, el formulario arranca con los datos de la cuenta (registro o
  // última compra). Se ajusta durante el render, una vez por usuario, y nunca
  // pisa lo que el cliente ya tipeó. El pago no se guarda: se elige en MP.
  const usuario = useAuthStore((s) => s.usuario);
  const actualizarEnvio = useAuthStore((s) => s.actualizarEnvio);
  const [prellenado, setPrellenado] = useState({ uid: "", aplicado: false });
  if (usuario?.id && prellenado.uid !== usuario.id) {
    const env = usuario.envio ?? {};
    const nombreCuenta = usuario.nombre && usuario.nombre !== usuario.email ? usuario.nombre : "";
    if (!nombre && nombreCuenta) setNombre(nombreCuenta);
    if (!email && usuario.email) setEmail(usuario.email);
    if (!direccion && env.direccion) setDireccion(env.direccion);
    if (!ciudad && env.ciudad) setCiudad(env.ciudad);
    if (!codigoPostal && env.codigo_postal) setCodigoPostal(env.codigo_postal);
    setPrellenado({ uid: usuario.id, aplicado: Boolean(env.direccion || env.ciudad) });
  }

  // Al volver de Mercado Pago (?orden_id=...) se lee el estado REAL desde
  // el servidor. Nada se da por pagado por el hecho de volver.
  useEffect(() => {
    if (!ordenIdUrl) return undefined;
    let viva = true;
    const acceso = sessionStorage.getItem(`ck_token_${ordenIdUrl}`) || "";
    obtenerEstadoCheckout(ordenIdUrl, acceso)
      .then((r) => {
        if (!viva) return;
        const restaurado = resolverRespaldo(r?.estado, pagoUrl);
        setConsulta({ id: ordenIdUrl, orden: r, error: "", restaurado });
      })
      .catch((err) => {
        if (!viva) return;
        setConsulta({
          id: ordenIdUrl,
          orden: null,
          error: traducirError(err?.message, idioma) || t(idioma, "chk.noEstado"),
          restaurado: false,
        });
      });
    return () => {
      viva = false;
    };
  }, [ordenIdUrl, pagoUrl, idioma]);

  const consultaVigente = consulta.id === ordenIdUrl;
  const consultando = Boolean(ordenIdUrl) && !consultaVigente;
  const orden = consultaVigente ? consulta.orden : null;

  const subtotalEst = useMemo(
    () =>
      carrito.reduce(
        (acc, item) =>
          acc + unitarioEstimado(item) * Number(item.cantidad ?? 1),
        0
      ),
    [carrito]
  );

  const costoEnvioEst = useMemo(() => {
    if (carrito.length === 0) return 0;
    return costoEnvio(subtotalEst, envio);
  }, [envio, subtotalEst, carrito.length]);

  const totalEst = subtotalEst + costoEnvioEst;

  // Cuotas reales de MP para el total estimado (informativo). Si el backend
  // no responde o no hay datos, el bloque no se muestra.
  useEffect(() => {
    if (totalEst <= 0) return;
    let viva = true;
    const temporizador = setTimeout(() => {
      obtenerCuotas(Math.round(totalEst * 100))
        .then((resp) => {
          if (viva) setCuotas(Array.isArray(resp?.opciones) ? resp.opciones : []);
        })
        .catch(() => {
          if (viva) setCuotas([]);
        });
    }, 400);
    return () => {
      viva = false;
      clearTimeout(temporizador);
    };
  }, [totalEst]);

  const confirmar = async (e) => {
    e.preventDefault();
    setError("");
    if (carrito.length === 0 || enviando || enviandoRef.current) return;
    if (!acepto) {
      // Consentimiento informado (Ley 25.326 / Ley 24.240): T&C y privacidad
      // aceptados explícitamente antes de crear la orden en el servidor.
      setError(t(idioma, "ck.error"));
      return;
    }
    enviandoRef.current = true;
    setEnviando(true);
    try {
      setPasoPago(t(idioma, "chk.creando"));
      const resp = await crearCheckout({
        items: carrito.map((item) => ({
          producto_id: item.producto_id ?? item.id,
          cantidad: Number(item.cantidad ?? 1),
        })),
        nombre: nombre.trim(),
        email: email.trim(),
        direccion: direccion.trim(),
        ciudad: ciudad.trim(),
        codigo_postal: codigoPostal.trim(),
        envio,
        idem,
        ...(cupon.trim() ? { cupon_codigo: cupon.trim() } : {}),
      });
      if (resp.acceso_token) {
        sessionStorage.setItem(`ck_token_${resp.orden_id}`, resp.acceso_token);
      }
      if (!esUrlMP(resp.init_point)) {
        throw new Error(t(idioma, "chk.respInvalida"));
      }
      // Con sesión, la dirección usada queda en la cuenta para la próxima
      // compra. Espera poco: nunca demora el paso a Mercado Pago.
      const env = usuario?.envio ?? {};
      const cambio =
        env.direccion !== direccion.trim() ||
        env.ciudad !== ciudad.trim() ||
        env.codigo_postal !== codigoPostal.trim();
      if (usuario && cambio) {
        await Promise.race([
          actualizarEnvio({ direccion, ciudad, codigo_postal: codigoPostal }),
          new Promise((r) => setTimeout(r, 1500)),
        ]);
      }
      // Respaldo por si vuelve de MP con fallo/cancelación: permite restaurar.
      try {
        sessionStorage.setItem(RESPALDO_CARRITO, JSON.stringify(carrito));
      } catch {
        /* respaldo opcional */
      }
      vaciarCarrito?.();
      window.location.href = resp.init_point;
    } catch (err) {
      setError(traducirError(err?.message, idioma) || t(idioma, "chk.noOrden"));
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
      setPasoPago("");
    }
  };

  if (ordenIdUrl || orden) {
    const estado = orden?.estado || "";
    const acreditada = estado === "pagada";
    return (
      <div className="checkout centrado">
        {acreditada && orden?.orden_id && (
          <CompraExitosa
            ordenId={String(orden.orden_id)}
            codigo={String(orden.orden_id).slice(0, 8)}
            destino={`/pedido/${orden.orden_id}`}
          />
        )}
        <div className="card anim-entrada checkout-exito">
          <span className="marca-centrada" aria-hidden="true">
            <Marca variante="simbolo" ancho={44} alto={44} decorativa />
          </span>
          {consultando && (
            <p className="badge badge-info" role="status">{t(idioma, "chk.consultando")}</p>
          )}
          {!consultando && orden && (
            <>
              <p className={`badge ${acreditada ? "badge-ok" : estado === "cancelada" ? "badge-peligro" : "badge-info"} hero-kicker`}>
                {acreditada && <FaCircleCheck aria-hidden="true" />}
                {!acreditada && pagoUrl === "fallo" && <FaTriangleExclamation aria-hidden="true" />}
                {" "}{ESTADO_TXT[estado] || estado}
              </p>
              <h1>{acreditada ? `${t(idioma, "chk.gracias")}${nombre ? `, ${nombre.split(" ")[0]}` : ""}!` : t(idioma, "chk.tuOrden")}</h1>
              <p className="texto-mutado">
                {t(idioma, "chk.orden")} <strong>{String(orden.orden_id || "").slice(0, 8)}</strong> {t(idioma, "chk.por")}{" "}
                <strong>{pesos(Number(orden.total_centavos ?? 0) / 100)}</strong>.
                {acreditada
                  ? ` ${t(idioma, "chk.pagoConfirmado")}`
                  : estado === "pendiente"
                    ? ` ${t(idioma, "chk.pagoPendiente")}`
                    : ` ${t(idioma, "chk.pagoNo")}`}
              </p>
            </>
          )}
          {consultaVigente && consulta.restaurado && (
            <p className="badge badge-info" role="status">
              {t(idioma, "chk.carritoRecuperado")} <Link to="/carrito">{t(idioma, "chk.verCarrito")}</Link>
            </p>
          )}
          {!consultando && !orden && (
            <>
              {consulta.error && <p className="badge badge-peligro checkout-error" role="alert">{consulta.error}</p>}
              <p className="texto-mutado">{t(idioma, "chk.noEncontrada")}</p>
            </>
          )}
          <div className="checkout-acciones">
            <Link to="/productos" className="btn-fantasma">{t(idioma, "chk.seguir")}</Link>
            <Link to="/cuenta" className="btn-primary">{t(idioma, "chk.verPedidos")}</Link>
          </div>
        </div>
      </div>
    );
  }

  if (carrito.length === 0) {
    return (
      <div className="checkout centrado">
        <div className="vacio anim-entrada">
          <span className="marca-centrada" aria-hidden="true">
            <Marca variante="simbolo" ancho={44} alto={44} decorativa />
          </span>
          <h1 className="vacio-titulo">{t(idioma, "chk.vacioT")}</h1>
          <p className="vacio-texto">{t(idioma, "chk.vacioS")}</p>
          <Link to="/productos" className="btn-primary">{t(idioma, "chk.verProd")}</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="checkout">
      <header className="seccion-head editorial">
        <div className="seccion-titular">
          <p className="kicker kicker-marca">
            <Marca variante="simbolo" ancho={20} alto={20} decorativa />
            <span><span className="kicker-num">{t(idioma, "chk.pagoSeguro")}</span> {t(idioma, "chk.checkout")}</span>
          </p>
          <h1>{t(idioma, "chk.finalizar")}</h1>
        </div>
        <span className="badge badge-info"><FaLock aria-hidden="true" /> {t(idioma, "chk.compraProt")}</span>
      </header>

      <form className="checkout-grid" onSubmit={confirmar}>
        <div className="checkout-col">
          <section className="card checkout-panel" aria-label={t(idioma, "chk.datosEnvio")}>
            <h2>{t(idioma, "chk.datosEnvio")}</h2>
            {prellenado.aplicado && (
              <p className="badge badge-ok checkout-prellenado" role="status">
                <FaCircleCheck aria-hidden="true" /> {t(idioma, "chk.prellenado")}
              </p>
            )}
            <div className="checkout-campos">
              <label>{t(idioma, "chk.nombre")}
                <input value={nombre} onChange={(e) => setNombre(e.target.value)} required autoComplete="name" />
              </label>
              <label>{t(idioma, "chk.email")}
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
              </label>
              <label>{t(idioma, "chk.direccion")}
                <input value={direccion} onChange={(e) => setDireccion(e.target.value)} required autoComplete="street-address" />
              </label>
              <div className="checkout-fila">
                <label>{t(idioma, "chk.ciudad")}
                  <input value={ciudad} onChange={(e) => setCiudad(e.target.value)} required autoComplete="address-level2" />
                </label>
                <label>{t(idioma, "chk.cp")}
                  <input value={codigoPostal} onChange={(e) => setCodigoPostal(e.target.value)} required inputMode="numeric" autoComplete="postal-code" />
                </label>
              </div>
              <label>{t(idioma, "chk.cupon")}
                <input value={cupon} onChange={(e) => setCupon(e.target.value)} placeholder={t(idioma, "chk.cuponPh")} autoComplete="off" />
              </label>
            </div>

            <div className="checkout-opciones" role="radiogroup" aria-label={t(idioma, "chk.metodoEnvio")}>
              <label className={envio === "estandar" ? "activo" : ""}>
                <input type="radio" name="envio" value="estandar" checked={envio === "estandar"} onChange={() => setEnvio("estandar")} />
                <CamionEnvio /> {t(idioma, "chk.estandar")} — {subtotalEst >= UMBRAL_ENVIO_GRATIS ? t(idioma, "chk.gratis") : pesos(COSTO_ENVIO_ESTANDAR)}
              </label>
              <label className={envio === "express" ? "activo" : ""}>
                <input type="radio" name="envio" value="express" checked={envio === "express"} onChange={() => setEnvio("express")} />
                <CamionEnvio className="camion--rapido" /> {t(idioma, "chk.express")} — {subtotalEst >= UMBRAL_ENVIO_GRATIS ? t(idioma, "chk.gratis") : pesos(COSTO_ENVIO_EXPRESS)}
              </label>
            </div>
          </section>

          <section className="card checkout-panel" aria-label={`${t(idioma, "chk.pago")} ${t(idioma, "chk.mpTitulo")}`}>
            <h2><img src={logoMP} alt="" aria-hidden="true" className="pago-logo" /> {t(idioma, "chk.mpTitulo")}</h2>
            <div className="pago-mp-panel">
              <img src={logoMP} alt="Mercado Pago" className="pago-logo-lg" />
              <p className="texto-mutado">{t(idioma, "chk.mpTexto")}</p>
            </div>
          </section>
        </div>

        <aside className="card checkout-resumen" aria-label={t(idioma, "chk.resumen")}>
          <h2>{t(idioma, "chk.resumen")}</h2>
          <ul className="checkout-items">
            {carrito.map((item) => (
              <li key={item.id}>
                <span>{item.nombre} × {item.cantidad}</span>
                <strong>{pesos(unitarioEstimado(item) * Number(item.cantidad ?? 1))}</strong>
              </li>
            ))}
          </ul>
          <dl className="checkout-totales">
            <div><dt>{t(idioma, "chk.subtotal")}</dt><dd>{pesos(subtotalEst)}</dd></div>
            <div><dt>{t(idioma, "chk.envio")}</dt><dd>{costoEnvioEst === 0 ? t(idioma, "chk.gratis") : pesos(costoEnvioEst)}</dd></div>
            <div className="total"><dt>{t(idioma, "chk.total")}</dt><dd>{pesos(totalEst)}</dd></div>
          </dl>
          {cuotas.length > 0 && (
            <div className="checkout-cuotas">
              <p className="checkout-cuotas-titulo">{t(idioma, "chk.cuotasTitulo")}</p>
              <ul>
                {cuotas.map((op) => (
                  <li key={op.cuotas}>
                    <span>{op.cuotas} {t(idioma, "chk.cuotasDe")} {pesos(op.valor_cuota_centavos / 100)}</span>
                    <em className={op.sin_interes ? "destacado" : ""}>
                      {op.sin_interes ? t(idioma, "chk.sinInteres") : pesos(op.total_centavos / 100)}
                    </em>
                  </li>
                ))}
              </ul>
              <p className="checkout-cuotas-nota">{t(idioma, "chk.cuotasNota")}</p>
            </div>
          )}
          <p className="texto-mutado checkout-nota">{t(idioma, "chk.nota")}</p>
          <div className="checkout-consent">
            <div className="checkout-consent-fila">
              <input
                id="checkout-consent"
                type="checkbox"
                checked={acepto}
                onChange={(e) => setAcepto(e.target.checked)}
              />
              <label htmlFor="checkout-consent">{t(idioma, "ck.consentimiento")}</label>
            </div>
            <p className="texto-mutado checkout-consent-docs">
              <Link to="/terminos" className="enlace-legales">{t(idioma, "ft.tos")}</Link>
              {" · "}
              <Link to="/privacidad" className="enlace-legales">{t(idioma, "ft.privacidad")}</Link>
            </p>
          </div>
          {error && <p className="badge badge-peligro checkout-error" role="alert">{error}</p>}
          {enviando && pasoPago && <p className="badge badge-info" role="status">{pasoPago}</p>}
          <button type="submit" className="btn-primary" disabled={enviando}>
            {enviando ? t(idioma, "chk.creandoOrden") : `${t(idioma, "chk.pagar")} ${pesos(totalEst)} ${t(idioma, "chk.con")} Mercado Pago`}
          </button>
          <Link to="/carrito" className="btn-fantasma">{t(idioma, "chk.volver")}</Link>
        </aside>
      </form>
    </div>
  );
}

export default Checkout;
