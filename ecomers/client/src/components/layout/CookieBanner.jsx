import { useState } from "react";
import useIdiomaStore, { t } from "../../store/idiomaStore";
import "./CookieBanner.css";

// Consentimiento de cookies (Ley 25.326 / AAIP). Clave localStorage propia
// para no chocar con el de tema (el store de idioma usa otra).
const CLAVE_CONSENTIMIENTO = "ht-consent";

function leerDecision() {
  try {
    return globalThis.localStorage?.getItem(CLAVE_CONSENTIMIENTO) || null;
  } catch {
    // Storage bloqueado (privacidad/incógnito): sin decisión registrada.
    return null;
  }
}

function CookieBanner() {
  const idioma = useIdiomaStore((s) => s.idioma);
  const [decision, setDecision] = useState(leerDecision);

  const guardar = (valor) => {
    try {
      globalThis.localStorage?.setItem(CLAVE_CONSENTIMIENTO, valor);
    } catch {
      /* storage bloqueado: la decisión se respeta por esta sesión */
    }
    setDecision(valor);
  };

  const aceptar = () => guardar("aceptado");
  const rechazar = () => guardar("rechazado");
  const configurar = () => {
    try {
      globalThis.localStorage?.removeItem(CLAVE_CONSENTIMIENTO);
    } catch {
      /* noop */
    }
    setDecision(null);
  };

  if (decision) return null;

  return (
    <div className="cookie-banner" role="region" aria-labelledby="cookie-banner-titulo">
      <div className="cookie-banner-fila">
        <div className="cookie-banner-texto">
          <h2 id="cookie-banner-titulo">{t(idioma, "ck.bannerTitulo")}</h2>
          <p>{t(idioma, "ck.bannerTexto")}</p>
        </div>
        <div className="cookie-banner-acciones">
          <button type="button" className="btn-fantasma" onClick={aceptar}>
            {t(idioma, "ck.aceptar")}
          </button>
          <button type="button" className="btn-primary" onClick={rechazar}>
            {t(idioma, "ck.rechazar")}
          </button>
        </div>
      </div>
      <button type="button" className="cookie-banner-configurar" onClick={configurar}>
        {t(idioma, "ck.configurar")}
      </button>
    </div>
  );
}

export default CookieBanner;
