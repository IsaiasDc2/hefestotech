import { Link } from "react-router";
import useIdiomaStore, { t } from "../../store/idiomaStore";
import "./Legal.css";

function Arrepentimiento() {
  const idioma = useIdiomaStore((s) => s.idioma);
  return (
    <div className="legal">
      <header className="legal-hero anim-entrada">
        <p className="badge badge-info hero-kicker">{t(idioma, "leg.arRepTitulo")}</p>
        <h1>{t(idioma, "leg.arRepTitulo")}</h1>
        <p className="legal-intro">{t(idioma, "leg.arRepCuerpo")}</p>
      </header>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.arRepTitulo")}</h2>
        <p>
          El comprador puede desistir de la compra dentro de los plazos y
          condiciones de la Ley 24.240 de Defensa del Consumidor (art. 34) y de la
          normativa vigente de defensa del consumidor, sin necesidad de justificar
          el motivo.
        </p>
        <ul className="legal-lista">
          <li>Podés retirar el desistimiento en cualquier momento antes de la entrega o del pago confirmado.</li>
          <li>Las excepciones legales (productos perecederos, hechos a medida o ya usados) se informan en el checkout.</li>
        </ul>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.tLey")}</h2>
        <p>
          La relación de compraventa se rige por la Ley 24.240, la Ley 25.326 y el
          Código Civil y Comercial de la Nación.
        </p>
      </section>

      <div className="legal-cta">
        <Link to="/productos" className="btn-primary">
          {t(idioma, "leg.irCompra")}
        </Link>
      </div>
    </div>
  );
}

export default Arrepentimiento;
