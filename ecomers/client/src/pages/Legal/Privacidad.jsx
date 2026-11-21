import { Link } from "react-router";
import useIdiomaStore, { t } from "../../store/idiomaStore";
import "./Legal.css";

function Privacidad() {
  const idioma = useIdiomaStore((s) => s.idioma);
  return (
    <div className="legal">
      <header className="legal-hero anim-entrada">
        <p className="badge badge-info hero-kicker">{t(idioma, "leg.privTitulo")}</p>
        <h1>{t(idioma, "leg.privTitulo")}</h1>
        <p className="legal-intro">{t(idioma, "leg.privCuerpo")}</p>
      </header>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.privResponsable")}</h2>
        <p>
          Responsable del tratamiento: HefestoTech. CUIT: [por completar]. Domicilio:
          [por completar]. Contacto: [por completar]. La base de los tratamientos que
          se describen en esta política se ajusta a las finalidades informadas al
          usuario en el momento de la recolección.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.privDatos")}</h2>
        <p>
          Los datos que se tratan son los necesarios para gestionar la compra
          (nombre, email, dirección, ciudad, código postal, ítems), los datos de
          la pasarela de pago (referencias), la suscripción al newsletter (email)
          y los datos de contacto/reclamos.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.privFinalidades")}</h2>
        <p>
          Finalidad: cumplir la relación comercial, gestionar envíos y pagos,
          enviar notificaciones de pedido, responder consultas y, con consentimiento,
          enviar newsletters.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.privCesiones")}</h2>
        <p>
          Los datos se comparten con proveedores habilitados (pasarela de pago,
          base de datos, mensajería) conforme a la normativa vigente.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.privDerechos")}</h2>
        <p>
          El titular puede ejercer sus derechos de acceso, rectificación,
          actualización, supresión, oposición y rechazo frente a la tienda, por el
          canal público de contacto. La solicitud se registra y se da respuesta
          dentro de los plazos legales vigentes.
        </p>
      </section>

      <section className="legal-seccion">
        <h2>{t(idioma, "leg.privSeguridad")}</h2>
        <p>
          Medidas de seguridad técnicas y organizativas para la protección de los
          datos personales.
        </p>
      </section>

      <div className="legal-cta">
        <p>{t(idioma, "leg.privCuerpo")}</p>
        <Link to="/cookies" className="btn-fantasma">
          {t(idioma, "ft.cookies")}
        </Link>
      </div>
    </div>
  );
}

export default Privacidad;
