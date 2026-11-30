import { lazy, useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import Layout from "./components/layout/Layout";
import useCartStore from "./store/cartStore";
import useAuthStore from "./store/authStore";
import useIdiomaStore, { t } from "./store/idiomaStore";
import { useSeoRuta } from "./hooks/useSeo";

const Home = lazy(() => import("./pages/Home/Home"));
const Productos = lazy(() => import("./components/product/Producto"));
const ProductoDetalle = lazy(() => import("./components/product/ProductList"));
const Carrito = lazy(() => import("./pages/Carrito/Carrito"));
const Checkout = lazy(() => import("./pages/Checkout/Checkout"));
const PagoResultado = lazy(() => import("./pages/Checkout/PagoResultado"));
const PedidoDetalle = lazy(() => import("./pages/Checkout/PedidoDetalle"));
const Cuenta = lazy(() => import("./pages/Profile/Cuenta"));
const Admin = lazy(() => import("./pages/Admin/Admin"));
const ReclamoPublico = lazy(() => import("./pages/Admin/ReclamoPublico"));
const Acerca = lazy(() => import("./pages/About/Acerca"));
const Contactanos = lazy(() => import("./pages/Contact/Contacto"));
const Armador = lazy(() => import("./armador/Armador"));
const Terminos = lazy(() => import("./pages/Legal/Terminos"));
const Privacidad = lazy(() => import("./pages/Legal/Privacidad"));
const Cookies = lazy(() => import("./pages/Legal/Cookies"));
const Arrepentimiento = lazy(() => import("./pages/Legal/Arrepentimiento"));
const Showroom3D = lazy(() => import("./pages/Showroom3D/Showroom3D"));
const NotFound = lazy(() => import("./pages/NotFound"));

// Guard de /cuenta: espera a que el store resuelva la sesión. Los invitados
// pasan (la página les muestra el login); los autenticados también.
function GuardiaCuenta({ children }) {
  const idioma = useIdiomaStore((s) => s.idioma);
  const estadoAuth = useAuthStore((s) => s.estadoAuth);
  if (estadoAuth === "inicial" || estadoAuth === "cargando") {
    return (
      <p className="detalle-estado" role="status">
        {t(idioma, "app.verificando")}
      </p>
    );
  }
  return children;
}

// Guard de /admin: el backend decide quién es staff y qué módulos ve
// (`GET /api/admin/sesion`). Acá solo se evita entrar sin sesión o sin
// permisos; ningún endpoint confía en este filtro.
function GuardiaAdmin({ children }) {
  const idioma = useIdiomaStore((s) => s.idioma);
  const estadoAuth = useAuthStore((s) => s.estadoAuth);
  const accesoAdmin = useAuthStore((s) => s.accesoAdmin);
  const permisosCargando = useAuthStore((s) => s.permisosCargando);
  const revalidar = useAuthStore((s) => s.revalidar);

  useEffect(() => {
    if (estadoAuth === "autenticado" && accesoAdmin === "desconocido" && !permisosCargando) {
      revalidar();
    }
  }, [estadoAuth, accesoAdmin, permisosCargando, revalidar]);

  const verificando =
    estadoAuth === "inicial" ||
    estadoAuth === "cargando" ||
    (estadoAuth === "autenticado" &&
      (permisosCargando || accesoAdmin === "desconocido"));

  if (verificando) {
    return (
      <p className="detalle-estado" role="status">
        {t(idioma, "app.verificando")}
      </p>
    );
  }
  if (estadoAuth === "autenticado" && accesoAdmin === "autorizado") {
    return children;
  }
  return (
    <div className="detalle-estado" role="alert">
      <p className="vacio-titulo">{t(idioma, "app.restringido")}</p>
      <p className="vacio-texto">
        {t(idioma, "app.restringidoT")}
      </p>
      <div className="detalle-acciones-error">
        <Link to="/">← {t(idioma, "app.volver")}</Link>
        <Link to="/cuenta">{t(idioma, "app.miCuenta")}</Link>
        {accesoAdmin === "error" && (
          <button
            type="button"
            className="btn-fantasma"
            onClick={() => revalidar()}
          >
            Reintentar
          </button>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const carrito = useCartStore((s) => s.carrito);
  const isCartOpen = useCartStore((s) => s.isCartOpen);
  const abrirCarrito = useCartStore((s) => s.abrirCarrito);
  const cerrarCarrito = useCartStore((s) => s.cerrarCarrito);
  const agregarAlCarrito = useCartStore((s) => s.agregarAlCarrito);
  const eliminarDelCarrito = useCartStore((s) => s.eliminarDelCarrito);
  const aumentarCantidad = useCartStore((s) => s.aumentarCantidad);
  const disminuirCantidad = useCartStore((s) => s.disminuirCantidad);
  const vaciarCarrito = useCartStore((s) => s.vaciarCarrito);
  const cargarSesion = useAuthStore((s) => s.cargarSesion);
  const suscribirseACambios = useAuthStore((s) => s.suscribirseACambios);

  useEffect(() => {
    cargarSesion?.();
    const desuscribir = suscribirseACambios?.();
    return () => desuscribir?.();
  }, [cargarSesion, suscribirseACambios]);

  const cantidadCarrito = carrito.reduce((acc, item) => acc + item.cantidad, 0);

  return (
    <>
    <SeoRuta />
    <DesplazarArriba />
    <Routes>
      <Route
        path="/"
        element={
          <Layout
            cantidadCarrito={cantidadCarrito}
            abrirCarrito={abrirCarrito}
            isCartOpen={isCartOpen}
            cerrarCarrito={cerrarCarrito}
            carrito={carrito}
            eliminarDelCarrito={eliminarDelCarrito}
            aumentarCantidad={aumentarCantidad}
            disminuirCantidad={disminuirCantidad}
          />
        }
      >
        <Route index element={<Home agregarAlCarrito={agregarAlCarrito} />} />
        <Route
          path="productos"
          element={<Productos agregarAlCarrito={agregarAlCarrito} />}
        />
        <Route
          path="producto/:id"
          element={<ProductoDetalle agregarAlCarrito={agregarAlCarrito} />}
        />
        <Route
          path="carrito"
          element={
            <Carrito
              carrito={carrito}
              eliminarDelCarrito={eliminarDelCarrito}
              aumentarCantidad={aumentarCantidad}
              disminuirCantidad={disminuirCantidad}
            />
          }
        />
        <Route
          path="checkout"
          element={
            <Checkout carrito={carrito} vaciarCarrito={vaciarCarrito} />
          }
        />
        <Route path="cuenta" element={<GuardiaCuenta><Cuenta /></GuardiaCuenta>} />
        <Route path="pago-exito" element={<PagoResultado tipo="exito" />} />
        <Route path="pago-pendiente" element={<PagoResultado tipo="pendiente" />} />
        <Route path="pago-fallido" element={<PagoResultado tipo="fallido" />} />
        <Route path="pedido/:id" element={<PedidoDetalle />} />
        <Route path="reclamo" element={<ReclamoPublico />} />
        <Route path="admin" element={<GuardiaAdmin><Admin /></GuardiaAdmin>}>
          {/* El shell lee :modulo con useParams y deriva a /admin/:modulo. */}
          <Route path=":modulo" element={null} />
          <Route path="*" element={null} />
        </Route>
        <Route path="acerca" element={<Acerca />} />
        <Route path="contactanos" element={<Contactanos />} />
        <Route path="armar" element={<Armador />} />
        <Route path="3d" element={<Showroom3D />} />
        <Route path="/terminos" element={<Terminos />} />
        <Route path="/privacidad" element={<Privacidad />} />
        <Route path="/cookies" element={<Cookies />} />
        <Route path="/arrepentimiento" element={<Arrepentimiento />} />
        {/* Rutas viejas del armador v1 (ya reemplazado por /armar). */}
        <Route path="armar-pc" element={<Navigate to="/armar" replace />} />
        <Route path="arma-tu-pc" element={<Navigate to="/armar" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
      </Routes>
    </>
  );
}

function SeoRuta() {
  // Se monta antes que las páginas: su efecto corre primero y la página
  // de detalle puede sobreescribir el título con el nombre real.
  useSeoRuta();
  return null;
}

function DesplazarArriba() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}
