import { Link } from "react-router";
import useIdiomaStore, { t } from "../../store/idiomaStore";
import "./Legal.css";

function Cookies() {
  const idioma = useIdiomaStore((s) => s.idioma);
  return (
    <div className="legal">
      <header className="legal-hero anim-entrada">
        <p className="badge badge-info hero-kicker">{t(idioma, "leg.cookiesTitulo")}</p>
        <h1>{t(idioma, "leg.cookiesTitulo")}</h1>
        <p className="legal-intro">{t(idioma, "leg.cookiesCuerpo")}</p>
      </header>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.cookiesTitulo")}</h2>
        <p>
          La tienda usa un cookie estrictamente necesaria de tipo localStorage para
          recordar la preferencia de tema (oscuro/claro). No se instalan cookies
          analíticas ni publicitarias de terceros en el sitio.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.privFinalidades")}</h2>
        <p>
          Las cookies y el almacenamiento local se usan solo para mantener la
          funcionalidad básica del sitio (tema y preferencias); no se comparten con
          terceros para rastreo.
        </p>
      </section>

      <div className="legal-cta">
        <p>{t(idioma, "leg.cookiesCuerpo")}</p>
        <Link to="/privacidad" className="btn-fantasma">
          {t(idioma, "ft.privacidad")}
        </Link>
      </div>
    </div>
  );
}

export default Cookies;
