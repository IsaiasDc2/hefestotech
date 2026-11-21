import { Link } from "react-router";
import useIdiomaStore, { t } from "../../store/idiomaStore";
import "./Legal.css";

function Terminos() {
  const idioma = useIdiomaStore((s) => s.idioma);
  return (
    <div className="legal">
      <header className="legal-hero anim-entrada">
        <p className="badge badge-info hero-kicker">{t(idioma, "leg.tTitulo")}</p>
        <h1>{t(idioma, "leg.tTitulo")}</h1>
        <p className="legal-intro">{t(idioma, "leg.tCuerpo")}</p>
      </header>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.tCompra")}</h2>
        <p>
          La tienda ofrece la compra online de hardware informático (notebooks, PCs
          armadas y componentes). El precio se muestra en pesos argentinos con el
          precio final (incluidos los impuestos que correspondan) y se cobra a través
          de Mercado Pago o de transferencia/depósito con comprobante.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.tEnvio")}</h2>
        <p>
          Los plazos y costos de envío se informan en el checkout según la
          categoría del pedido; el envío gratis aplica desde el subtotal umbral
          publicado.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.tGarantia")}</h2>
        <p>
          La tienda ofrece una garantía oficial de 12 meses sobre los productos
          vendidos, según la política publicada.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.tPropiedad")}</h2>
        <p>
          El contenido de la tienda (textos, diseño, logotipos) es propiedad de
          HefestoTech o está licenciado a favor de terceros debidamente autorizados.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.tLey")}</h2>
        <p>
          La relación se rige por la Ley 24.240 de Defensa del Consumidor, la Ley 25.326
          de Protección de Datos Personales y el Código Civil y Comercial de la Nación.
        </p>
      </section>

      <div className="legal-cta">
        <p>{t(idioma, "leg.tCuerpo")}</p>
        <Link to="/privacidad" className="btn-fantasma">
          {t(idioma, "ft.privacidad")}
        </Link>
      </div>
    </div>
  );
}

export default Terminos;
