"""HefestoTech · backend/checkout_api.py
Checkout con cálculo en servidor + webhook de Mercado Pago.

- POST /api/checkout/crear: recalcula precios/stock/envío desde la DB
  (service_role), crea la orden en `pendiente`, reserva stock con
  `adjust_stock` (motivo `reserva`) y crea la preferencia de MP con
  `external_reference = orden_id`. Devuelve {orden_id, init_point}.
  El cliente NUNCA envía precios ni totales: solo producto_id + cantidad.
- POST /api/webhooks/mercadopago: valida firma HMAC (x-signature, tiempo
  constante), idempotencia (eventos_webhook), consulta el pago a la API de
  MP, verifica monto, confirma (reclasifica reserva→venta, emite
  comprobante) o cancela con liberación de stock. Reintentos seguros.
- POST /api/checkout/liberar-expiradas: cancela pendientes con expira_at
  vencida (>60 min) liberando la reserva.
- GET /api/checkout/estado/{id}: estado real de la orden (el front lo usa
  al volver de MP en vez de inventar estados).
- GET /api/checkout/cuotas: cuotas informativas de Mercado Pago (Visa y
  Master) para el resumen; no interviene en el cobro.

- PAGOS_MP_HABILITADOS (default `0`): switch operativo de Mercado Pago online.
  Con `0` el checkout no arma preferencias de pago: no se puede comprar online
  hasta que se reactive el flag en el entorno (`1`).

Patrones espejo de admin_api.py: REST a Supabase con service_role, RPC,
montos en centavos enteros, rate-limit en memoria, errores genéricos.
No se loguean ni devuelven secretos. /api/crear-preferencia (main.py)
queda intacto (flujo MP sandbox existente).
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, field_validator

from comprobantes import comprobante_pdf, obtener_comprobante
from mailer import notificar_estado
from reposicion import evaluar_varios
from storage import StorageError, borrar as borrar_archivo, firmar as firmar_archivo, subir as subir_archivo

router = APIRouter()

# ------------------------------------------------- constantes de negocio ---
# Pesos ARS en centavos (el front los usa solo para ESTIMAR lo visible;
# el total que se cobra sale de acá).
UMBRAL_ENVIO_GRATIS_CENT = 150_000 * 100
ENVIO_ESTANDAR_CENT = 5_000 * 100
ENVIO_EXPRESS_CENT = 12_000 * 100
ENVIOS_VALIDOS = {"estandar", "express"}
EXPIRA_MINUTOS = 60

_MP_HOSTS = (
    "mercadopago.com",
    "mercadopago.com.ar",
    "mercadolibre.com",
)


def _es_url_mp(url: str) -> bool:
    try:
        from urllib.parse import urlparse

        u = urlparse(url)
        host = (u.hostname or "").lower()
        return u.scheme == "https" and any(
            host == h or host.endswith(f".{h}") for h in _MP_HOSTS
        )
    except Exception:
        return False


# ------------------------------------------------------------ supabase ---
def _env() -> tuple[str, str]:
    url = os.getenv("SUPABASE_URL", "").rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
    if not url or not key:
        raise HTTPException(status_code=503, detail="Backend sin conexión a la base de datos.")
    return url, key


_cliente: Optional[httpx.Client] = None


def _client() -> httpx.Client:
    global _cliente
    if _cliente is None:
        url, key = _env()
        _cliente = httpx.Client(
            base_url=f"{url}/rest/v1",
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=15.0,
        )
    return _cliente


_ERRORES_SEGUROS = {
    "cupón inexistente", "cupón inactivo", "cupón vencido", "cupón agotado",
    "no alcanza el mínimo de compra", "porcentaje inválido", "subtotal inválido",
    "stock insuficiente", "delta no puede ser cero",
    "producto inexistente o en papelera", "pedido inexistente",
    "conflicto de versión: recargá el pedido",
}


def _mensaje_seguro(detalle: str) -> str:
    for seguro in _ERRORES_SEGUROS:
        if seguro in (detalle or ""):
            return seguro
    if "transición inválida" in (detalle or ""):
        return "La orden ya fue procesada."
    return "Operación no disponible. Intentá de nuevo más tarde."


def _sb_error(exc: httpx.HTTPStatusError) -> HTTPException:
    try:
        detalle = exc.response.json().get("message", "")
    except Exception:
        detalle = ""
    print(f"ERROR checkout_api: supabase {exc.response.status_code}.")
    return HTTPException(status_code=502, detail=_mensaje_seguro(str(detalle)))


def _sb_get(tabla: str, params: dict[str, Any]) -> Any:
    try:
        r = _client().get(f"/{tabla}", params=params)
        r.raise_for_status()
        return r.json()
    except httpx.HTTPStatusError as e:
        raise _sb_error(e)
    except httpx.HTTPError:
        print("ERROR checkout_api: fallo de red hacia supabase.")
        raise HTTPException(status_code=502, detail="No se pudo consultar la base de datos.")


def _sb_post(tabla: str, fila: dict[str, Any], prefer: str = "return=representation") -> Any:
    try:
        r = _client().post(f"/{tabla}", json=fila, headers={"Prefer": prefer})
        r.raise_for_status()
        # Con "return=minimal" Supabase responde 201 sin cuerpo: no hay JSON que leer.
        return r.json() if r.content else None
    except httpx.HTTPStatusError as e:
        raise _sb_error(e)
    except httpx.HTTPError:
        print("ERROR checkout_api: fallo de red hacia supabase.")
        raise HTTPException(status_code=502, detail="No se pudo guardar en la base de datos.")


def _sb_patch(tabla: str, params: dict[str, Any], cambios: dict[str, Any]) -> Any:
    try:
        r = _client().patch(f"/{tabla}", params=params, json=cambios,
                            headers={"Prefer": "return=representation"})
        r.raise_for_status()
        return r.json()
    except httpx.HTTPStatusError as e:
        raise _sb_error(e)
    except httpx.HTTPError:
        print("ERROR checkout_api: fallo de red hacia supabase.")
        raise HTTPException(status_code=502, detail="No se pudo guardar en la base de datos.")


def _rpc(funcion: str, args: dict[str, Any]) -> Any:
    try:
        r = _client().post(f"/rpc/{funcion}", json=args)
        r.raise_for_status()
        return r.json()
    except httpx.HTTPStatusError as e:
        raise _sb_error(e)
    except httpx.HTTPError:
        print("ERROR checkout_api: fallo de red hacia supabase (rpc).")
        raise HTTPException(status_code=502, detail="No se pudo completar la operación.")


def _insertar_crudo(tabla: str, fila: dict[str, Any]) -> tuple[bool, Any]:
    """POST crudo. Devuelve (creado, filas). creado=False si hubo 409."""
    try:
        r = _client().post(f"/{tabla}", json=fila,
                           headers={"Prefer": "return=representation"})
        r.raise_for_status()
        return True, r.json()
    except httpx.HTTPStatusError as e:
        if e.response.status_code == 409:
            return False, []
        raise _sb_error(e)
    except httpx.HTTPError:
        print("ERROR checkout_api: fallo de red hacia supabase.")
        raise HTTPException(status_code=502, detail="No se pudo guardar en la base de datos.")


# ------------------------------------------------------------------ auth ---
def _uid_desde_bearer(authorization: Optional[str]) -> Optional[str]:
    """JWT opcional: None = invitado. Header presente pero inválido = 401."""
    if not authorization:
        return None
    if not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Sesión inválida o vencida.")
    bearer = authorization.split(" ", 1)[1].strip()
    if not bearer:
        raise HTTPException(status_code=401, detail="Sesión inválida o vencida.")
    url = os.getenv("SUPABASE_URL", "").rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
    if not url or not key:
        raise HTTPException(status_code=503, detail="Backend sin conexión a la base de datos.")
    try:
        r = httpx.get(f"{url}/auth/v1/user",
                      headers={"apikey": key, "Authorization": f"Bearer {bearer}"},
                      timeout=10.0)
    except httpx.HTTPError:
        print("ERROR checkout_api: fallo validando sesión.")
        raise HTTPException(status_code=503, detail="No se pudo validar la sesión.")
    if r.status_code != 200:
        raise HTTPException(status_code=401, detail="Sesión inválida o vencida.")
    try:
        uid = r.json().get("id", "")
    except Exception:
        uid = ""
    if not uid:
        raise HTTPException(status_code=401, detail="Sesión inválida o vencida.")
    return uid


# ------------------------------------------------------------- rate limit ---
_LIMITE_VENTANA_SEG = 60
_registro: dict[str, deque] = defaultdict(deque)


def _limitar(ip: str, clave: str, max_req: int) -> None:
    ahora = time.monotonic()
    cola = _registro[f"{clave}:{ip}"]
    while cola and ahora - cola[0] > _LIMITE_VENTANA_SEG:
        cola.popleft()
    if len(cola) >= max_req:
        raise HTTPException(status_code=429, detail="Demasiadas solicitudes. Esperá un momento.")
    cola.append(ahora)


# ------------------------------------------------------------------ plata ---
def _a_centavos(valor: Any) -> int:
    try:
        return int(round(float(valor or 0) * 100))
    except (TypeError, ValueError):
        return 0


def _a_pesos(centavos: int) -> float:
    return round(int(centavos) / 100, 2)


def _descuento_centavos(subtotal: int, tipo: str, valor: int) -> int:
    if subtotal < 0:
        raise ValueError("subtotal inválido")
    if tipo == "porcentaje":
        if valor <= 0 or valor > 100:
            raise ValueError("porcentaje inválido")
        return (subtotal * valor) // 100
    if tipo == "monto":
        if valor <= 0:
            raise ValueError("monto inválido")
        return min(valor, subtotal)
    raise ValueError("tipo de cupón inválido")


# ---------------------------------------------------------------- modelos ---
class CheckoutItem(BaseModel):
    producto_id: str
    cantidad: int

    @field_validator("producto_id")
    @classmethod
    def _pid(cls, v: str) -> str:
        v = (v or "").strip()
        if not v or len(v) > 60:
            raise ValueError("Identificador de producto inválido.")
        return v

    @field_validator("cantidad")
    @classmethod
    def _cant(cls, v: int) -> int:
        if v is None or int(v) < 1 or int(v) > 100:
            raise ValueError("La cantidad debe estar entre 1 y 100.")
        return int(v)


class CheckoutCrear(BaseModel):
    items: list[CheckoutItem]
    nombre: str = ""
    email: str = ""
    direccion: str = ""
    ciudad: str = ""
    codigo_postal: str = ""
    envio: str = "estandar"
    cupon_codigo: str = ""
    idem: str = ""

    @field_validator("items")
    @classmethod
    def _items(cls, v: list[CheckoutItem]) -> list[CheckoutItem]:
        if not v or len(v) > 50:
            raise ValueError("La orden debe tener entre 1 y 50 líneas.")
        return v

    @field_validator("nombre", "email", "direccion", "ciudad", "codigo_postal")
    @classmethod
    def _textos(cls, v: str) -> str:
        v = (v or "").strip()
        if len(v) > 320:
            raise ValueError("Dato demasiado largo.")
        return v

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        # Va al comprobante y a los avisos: vacío se admite (compra con
        # sesión), pero si viene tiene que ser un email con forma real.
        if v and (len(v) > 200 or not _EMAIL_RE.match(v)):
            raise ValueError("Email inválido.")
        return v.lower()

    @field_validator("envio")
    @classmethod
    def _envio(cls, v: str) -> str:
        v = (v or "").strip().lower() or "estandar"
        if v not in ENVIOS_VALIDOS:
            raise ValueError("Método de envío inválido.")
        return v

    @field_validator("cupon_codigo")
    @classmethod
    def _cupon(cls, v: str) -> str:
        v = (v or "").strip().upper()
        if len(v) > 40:
            raise ValueError("Código de cupón inválido.")
        return v

    @field_validator("idem")
    @classmethod
    def _idem(cls, v: str) -> str:
        v = (v or "").strip()
        if len(v) > 64:
            raise ValueError("Clave de intento inválida.")
        if v and not re.fullmatch(r"[A-Za-z0-9_-]+", v):
            raise ValueError("Clave de intento inválida.")
        return v


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _token_acceso(request: Request, token: str = "") -> str:
    """Token de invitado: header X-Orden-Token (preferido) o ?token= (links
    viejos y PDF). Por header no queda en logs de proxies ni en el historial."""
    return (request.headers.get("x-orden-token") or token or "").strip()


# ------------------------------------------------------------------ urls ---
def _frontend_base() -> str:
    base = os.getenv("FRONTEND_URL", "").rstrip("/") or "http://localhost:5173"
    if not base.lower().startswith(("http://", "https://")):
        return "http://localhost:5173"
    return base


def _backend_base() -> str:
    base = os.getenv("BACKEND_URL", "").rstrip("/") or ""
    if not base.lower().startswith(("http://", "https://")):
        return ""
    return base


def _backend_publica_o_falla() -> str:
    """URL pública para notification_url. Falla explícito si no hay BACKEND_URL."""
    base = _backend_base()
    if not base:
        raise HTTPException(status_code=503, detail="Pagos no configurados (BACKEND_URL).")
    return base


def _vence_cupon(vence_at: Any, ahora: datetime) -> bool:
    """True si el cupón está vencido. Parsea ISO con zona; ante formato
    inválido se considera vencido (fail-closed)."""
    if not vence_at:
        return False
    try:
        texto = str(vence_at).strip().replace("Z", "+00:00")
        venc = datetime.fromisoformat(texto)
        if venc.tzinfo is None:
            venc = venc.replace(tzinfo=timezone.utc)
        return venc <= ahora
    except Exception:
        return True


# --------------------------------------------------------- crear checkout ---
def _reservar(orden_id: str, lineas: list[dict[str, Any]], actor: Optional[str]) -> None:
    """Reserva stock línea por línea; ante falla libera lo reservado y cancela."""
    reservadas: list[dict[str, Any]] = []
    try:
        for lin in lineas:
            _rpc("adjust_stock", {
                "p_producto": lin["producto_id"], "p_delta": -lin["cantidad"],
                "p_motivo": "reserva", "p_nota": orden_id, "p_actor": actor,
            })
            reservadas.append(lin)
    except HTTPException as e:
        for lin in reservadas:
            try:
                _rpc("adjust_stock", {
                    "p_producto": lin["producto_id"], "p_delta": lin["cantidad"],
                    "p_motivo": "liberacion", "p_nota": f"{orden_id} rollback",
                    "p_actor": actor,
                })
            except HTTPException:
                print("ERROR checkout_api: no se pudo liberar reserva parcial.")
        _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, {"estado": "cancelada"})
        raise HTTPException(status_code=409, detail=_mensaje_seguro(e.detail))


def _parsear_expira(valor: Any) -> datetime:
    """Expiración vigente de una orden; si venció o es inválida, se renueva."""
    if isinstance(valor, str) and valor.strip():
        try:
            cuando = datetime.fromisoformat(valor.strip().replace("Z", "+00:00"))
            if cuando.tzinfo is None:
                cuando = cuando.replace(tzinfo=timezone.utc)
            if cuando > datetime.now(timezone.utc):
                return cuando
        except ValueError:
            pass
    return datetime.now(timezone.utc) + timedelta(minutes=EXPIRA_MINUTOS)


def _mp_habilitado() -> bool:
    """Mercado Pago online: switch operativo (PAGOS_MP_HABILITADOS).

    Desactivado por defecto (`0`): sin preferencias no se generan checkouts,
    es decir, no se puede comprar online hasta reactivarlo en el entorno.
    """
    return os.getenv("PAGOS_MP_HABILITADOS", "0").strip().lower() in ("1", "true", "si", "sí", "yes")


def _pref_mp(orden_id: str, lineas: list[dict[str, Any]], envio_cent: int,
             expira: datetime) -> str:
    """Crea la preferencia de Checkout Pro y devuelve el init_point.
    Montos siempre del servidor; nunca del payload del cliente."""
    if not _mp_habilitado():
        # Switch operativo desactivado: no se compra online.
        raise HTTPException(status_code=503, detail="Pagos online desactivados.")
    mp_token = os.getenv("MERCADOPAGO_ACCESS_TOKEN", "")
    if not mp_token:
        raise HTTPException(status_code=503, detail="Pagos no configurados.")
    import mercadopago

    sdk = mercadopago.SDK(mp_token)
    front = _frontend_base()
    pref = {
        "items": [{
            "title": lin["nombre"], "quantity": lin["cantidad"],
            "unit_price": _a_pesos(lin["unit_centavos"]), "currency_id": "ARS",
        } for lin in lineas],
        "shipments": {"cost": _a_pesos(envio_cent), "mode": "not_specified"},
        "external_reference": orden_id,
        "back_urls": {
            "success": f"{front}/checkout?orden_id={orden_id}&pago=exito",
            "failure": f"{front}/checkout?orden_id={orden_id}&pago=fallo",
            "pending": f"{front}/checkout?orden_id={orden_id}&pago=pendiente",
        },
        "notification_url": f"{_backend_publica_o_falla()}/api/webhooks/mercadopago",
        "expires": True,
        "expiration_date_to": expira.strftime("%Y-%m-%dT%H:%M:%S.000-03:00"),
        "auto_return": "approved",
    }
    resp = sdk.preference().create(pref)
    data = (resp or {}).get("response") or {}
    # En prod se prefiere init_point; sandbox solo como fallback de dev.
    init_point = data.get("init_point") or data.get("sandbox_init_point") or ""
    if not init_point or not _es_url_mp(init_point):
        raise ValueError("preferencia inválida")
    if data.get("id"):
        _sb_patch("ordenes", {"id": f"eq.{orden_id}"},
                  {"mp_preference_id": str(data["id"])})
    return init_point


def _orden_por_idem(idem: str) -> Optional[dict[str, Any]]:
    try:
        filas = _sb_get("ordenes", {
            "select": ("id,estado,acceso_token,expira_at,costo_envio_centavos,"
                       "total_centavos,mp_preference_id,"
                       "orden_items(producto_id,cantidad,precio,productos(nombre))"),
            "idem_key": f"eq.{idem}", "limit": 1,
        }) or []
    except HTTPException:
        # La columna idem_key llega con la migración 013; hasta entonces
        # se trata como "sin intento previo" (sin idempotencia).
        return None
    return filas[0] if filas else None


def _items_coinciden(previa: dict[str, Any], items: list[Any]) -> bool:
    """True si el intento repetido pide lo mismo que la orden existente."""
    pedidas = sorted((str(i.producto_id), int(i.cantidad)) for i in items)
    actuales = sorted(
        (str(i.get("producto_id")), int(i.get("cantidad") or 0))
        for i in (previa.get("orden_items") or [])
    )
    return pedidas == actuales


def _reusar_checkout(o: dict[str, Any]) -> dict[str, Any]:
    """Segunda llamada con la misma clave de intento: no duplica la orden."""
    duplicado = HTTPException(
        status_code=409,
        detail="Esa compra ya fue procesada. Revisá tus pedidos.",
    )
    if str(o.get("estado")) != "pendiente":
        raise duplicado
    lineas = [{
        "producto_id": i.get("producto_id"),
        "cantidad": int(i.get("cantidad") or 0),
        "unit_centavos": _a_centavos(i.get("precio")),
        "nombre": str(((i.get("productos") or {}) or {}).get("nombre") or "Producto")[:200],
    } for i in (o.get("orden_items") or []) if i.get("producto_id")]
    if not lineas:
        raise duplicado
    expira = _parsear_expira(o.get("expira_at"))
    try:
        init_point = _pref_mp(str(o["id"]), lineas,
                              int(o.get("costo_envio_centavos") or 0), expira)
    except HTTPException:
        raise
    except Exception:
        print("ERROR checkout_api: fallo interno al regenerar preferencia.")
        raise HTTPException(
            status_code=502,
            detail="No se pudo generar el link de pago. Intentá de nuevo más tarde.",
        )
    return {
        "orden_id": o["id"],
        "init_point": init_point,
        "total_centavos": int(o.get("total_centavos") or 0),
        "expira_at": expira.isoformat(),
        "acceso_token": o.get("acceso_token") or "",
    }


def _liberar(orden_id: str, lineas: list[dict[str, Any]], motivo: str,
             actor: Optional[str] = None) -> None:
    for lin in lineas:
        try:
            _rpc("adjust_stock", {
                "p_producto": lin["producto_id"], "p_delta": lin["cantidad"],
                "p_motivo": motivo, "p_nota": orden_id, "p_actor": actor,
            })
        except HTTPException:
            print("ERROR checkout_api: no se pudo liberar stock.")


# Cuotas informativas: consulta real a Mercado Pago con caché por monto
# exacto (TTL 10 min). No interviene en el cobro: el medio y las cuotas
# finales se eligen en la pantalla de MP.
_CUOTAS_TTL_SEG = 600
_CUOTAS_MEDIOS = ("visa", "master")
_CUOTAS_CACHE: dict[int, tuple[float, list[dict[str, Any]]]] = {}


def _cuotas_mp(monto_pesos: float) -> list[dict[str, Any]]:
    """Mejor opción real por cantidad de cuotas (2 a 12), según MP."""
    token = os.getenv("MERCADOPAGO_ACCESS_TOKEN", "")
    if not token:
        raise HTTPException(status_code=503, detail="Pagos no configurados.")
    mejor: dict[int, tuple[float, float]] = {}  # cuotas -> (total, valor)
    for medio in _CUOTAS_MEDIOS:
        try:
            respuesta = httpx.get(
                "https://api.mercadopago.com/v1/payment_methods/installments",
                params={"amount": monto_pesos, "payment_method_id": medio},
                headers={"Authorization": f"Bearer {token}"},
                timeout=10,
            )
            respuesta.raise_for_status()
            bloques = respuesta.json()
        except Exception:
            continue
        for bloque in bloques if isinstance(bloques, list) else []:
            for costo in (bloque.get("payer_costs") or []):
                try:
                    cuotas = int(costo.get("installments") or 0)
                    total = float(costo.get("total_amount") or 0)
                    valor = float(costo.get("installment_amount") or 0)
                except (TypeError, ValueError):
                    continue
                if not 2 <= cuotas <= 12 or total <= 0 or valor <= 0:
                    continue
                actual = mejor.get(cuotas)
                if actual is None or total < actual[0]:
                    mejor[cuotas] = (total, valor)
    return [{
        "cuotas": c,
        "valor_cuota_centavos": round(mejor[c][1] * 100),
        "total_centavos": round(mejor[c][0] * 100),
        "sin_interes": mejor[c][0] <= monto_pesos + 0.01,
    } for c in sorted(mejor)]


@router.get("/api/checkout/cuotas")
def cuotas_checkout(
    request: Request,
    total_centavos: int = Query(..., ge=100, le=10_000_000_000),
) -> dict[str, Any]:
    """Cuotas informativas de Mercado Pago para el total estimado del front.
    Solo lectura: no crea orden ni toca stock."""
    ip = request.client.host if request.client else "?"
    _limitar(ip, "checkout-cuotas", 30)
    ahora = time.time()
    guardado = _CUOTAS_CACHE.get(total_centavos)
    if guardado and (ahora - guardado[0]) < _CUOTAS_TTL_SEG:
        opciones = guardado[1]
    else:
        opciones = _cuotas_mp(_a_pesos(total_centavos))
        _CUOTAS_CACHE[total_centavos] = (ahora, opciones)
        for clave, (marca, _) in list(_CUOTAS_CACHE.items()):
            if ahora - marca > _CUOTAS_TTL_SEG:
                _CUOTAS_CACHE.pop(clave, None)
    return {"total_centavos": total_centavos, "opciones": opciones}


@router.post("/api/checkout/crear", status_code=201)
def crear_checkout(d: CheckoutCrear, request: Request) -> dict[str, Any]:
    ip = request.client.host if request.client else "?"
    _limitar(ip, "checkout-crear", 10)
    uid = _uid_desde_bearer(request.headers.get("authorization"))

    # Idempotencia: si esta clave de intento ya generó una orden vigente, se
    # reutiliza (doble submit o reintento de red) en vez de duplicar.
    idem = (d.idem or "").strip()
    if idem:
        previa = _orden_por_idem(idem)
        if previa is not None:
            estado_previa = str(previa.get("estado"))
            if estado_previa == "pendiente" and _items_coinciden(previa, d.items):
                return _reusar_checkout(previa)
            if estado_previa in ("pendiente", "cancelada"):
                # Intento distinto, fallido o expirado (stock ya liberado o
                # pedido viejo): se suelta la clave y se crea una orden nueva.
                _sb_patch("ordenes", {"id": f"eq.{previa['id']}"}, {"idem_key": None})
            else:
                raise HTTPException(
                    status_code=409,
                    detail="Esa compra ya fue procesada. Revisá tus pedidos.",
                )

    # 1. Precios y stock SIEMPRE desde la DB (lo que mande el cliente se ignora).
    ids = sorted({it.producto_id for it in d.items})
    prods = _sb_get("productos", {
        "select": "id,nombre,precio,precio_con_descuento,stock,activo,deleted_at",
        "id": f"in.({','.join(ids)})",
    }) or []
    por_id = {p["id"]: p for p in prods}
    lineas: list[dict[str, Any]] = []
    subtotal = 0
    for it in d.items:
        p = por_id.get(it.producto_id)
        if p is None or (p.get("deleted_at") is not None) or not p.get("activo", True):
            raise HTTPException(status_code=404, detail="Producto inexistente o no disponible.")
        if int(p.get("stock") or 0) < it.cantidad:
            raise HTTPException(status_code=409, detail="Stock insuficiente.")
        base = p.get("precio_con_descuento")
        if base is None:
            base = p.get("precio")
        unit = _a_centavos(base)
        if unit <= 0:
            raise HTTPException(status_code=409, detail="Producto sin precio válido.")
        subtotal += unit * it.cantidad
        lineas.append({
            "producto_id": it.producto_id,
            "cantidad": it.cantidad,
            "unit_centavos": unit,
            "nombre": str(p.get("nombre") or "Producto")[:200],
        })

    # 2. Cupón: se VALIDA acá, el uso se descuenta al acreditar (webhook).
    descuento = 0
    if d.cupon_codigo:
        cups = _sb_get("cupones", {
            "select": "codigo,tipo,valor,min_compra_centavos,usos_max,usos,activo,vence_at",
            "codigo": f"eq.{d.cupon_codigo}", "deleted_at": "is.null", "limit": 1,
        }) or []
        if not cups:
            raise HTTPException(status_code=400, detail="Cupón inexistente.")
        c = cups[0]
        ahora = datetime.now(timezone.utc)
        if not c.get("activo"):
            raise HTTPException(status_code=400, detail="Cupón inactivo.")
        if _vence_cupon(c.get("vence_at"), ahora):
            raise HTTPException(status_code=400, detail="Cupón vencido.")
        if c.get("usos_max") is not None and int(c.get("usos") or 0) >= int(c["usos_max"]):
            raise HTTPException(status_code=400, detail="Cupón agotado.")
        if subtotal < int(c.get("min_compra_centavos") or 0):
            raise HTTPException(status_code=400, detail="No alcanza el mínimo de compra.")
        try:
            descuento = _descuento_centavos(subtotal, c.get("tipo", ""), int(c.get("valor", 0)))
        except ValueError:
            raise HTTPException(status_code=400, detail="Cupón inválido.")

    # 3. Envío desde regla del servidor.
    if subtotal >= UMBRAL_ENVIO_GRATIS_CENT:
        envio_cent = 0
    else:
        envio_cent = ENVIO_EXPRESS_CENT if d.envio == "express" else ENVIO_ESTANDAR_CENT
    total = subtotal - descuento + envio_cent

    # 4. Orden pendiente + expiración + token de lectura para invitados.
    expira = datetime.now(timezone.utc) + timedelta(minutes=EXPIRA_MINUTOS)
    token = secrets.token_urlsafe(32)
    fila_orden: dict[str, Any] = {
        "user_id": uid,
        "nombre": d.nombre, "email": d.email, "direccion": d.direccion,
        "ciudad": d.ciudad, "codigo_postal": d.codigo_postal,
        "envio": d.envio, "pago_mock": "mercadopago",
        "subtotal": _a_pesos(subtotal), "costo_envio": _a_pesos(envio_cent),
        "total": _a_pesos(total),
        "subtotal_centavos": subtotal, "descuento_centavos": descuento,
        "total_centavos": total, "costo_envio_centavos": envio_cent,
        "cupon_codigo": d.cupon_codigo, "estado": "pendiente",
        "expira_at": expira.isoformat(), "acceso_token": token,
    }
    if idem:
        fila_orden["idem_key"] = idem
    try:
        creadas = _sb_post("ordenes", fila_orden) or []
    except HTTPException as e:
        detalle = str(e.detail or "")
        if idem and e.status_code == 400 and "idem_key" in detalle:
            # Migración 013 sin aplicar todavía: se sigue sin idempotencia
            # en vez de romper el checkout.
            fila_orden.pop("idem_key", None)
            creadas = _sb_post("ordenes", fila_orden) or []
        elif e.status_code == 409 and idem:
            # Carrera de doble submit: otra petición con la misma clave ganó.
            previa = _orden_por_idem(idem)
            if (previa is not None
                    and str(previa.get("estado")) == "pendiente"
                    and _items_coinciden(previa, d.items)):
                return _reusar_checkout(previa)
            raise
        else:
            raise
    if not creadas:
        raise HTTPException(status_code=502, detail="No se pudo crear la orden.")
    orden_id = creadas[0]["id"]
    _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, {"mp_external_reference": orden_id})

    # 5. Items con precios del servidor.
    _sb_post("orden_items", [
        {"orden_id": orden_id, "producto_id": lin["producto_id"],
         "cantidad": lin["cantidad"], "precio": _a_pesos(lin["unit_centavos"])}
        for lin in lineas
    ], prefer="return=minimal")

    # 6. Reserva de stock.
    _reservar(orden_id, lineas, uid)

    # 7. Preferencia MP (sandbox intacto): montos del servidor.
    if not _mp_habilitado():
        # Switch operativo desactivado: no se compra online.
        _liberar(orden_id, lineas, "liberacion")
        _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, {"estado": "cancelada"})
        raise HTTPException(status_code=503, detail="Pagos online desactivados.")
    if not os.getenv("MERCADOPAGO_ACCESS_TOKEN", ""):
        _liberar(orden_id, lineas, "liberacion")
        _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, {"estado": "cancelada"})
        raise HTTPException(status_code=503, detail="Pagos no configurados.")
    try:
        init_point = _pref_mp(orden_id, lineas, envio_cent, expira)
    except Exception:
        print("ERROR checkout_api: fallo interno al generar preferencia.")
        _liberar(orden_id, lineas, "liberacion")
        _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, {"estado": "cancelada"})
        raise HTTPException(
            status_code=502,
            detail="No se pudo generar el link de pago. Intentá de nuevo más tarde.",
        )

    return {
        "orden_id": orden_id,
        "init_point": init_point,
        "total_centavos": total,
        "expira_at": expira.isoformat(),
        "acceso_token": token,
    }


# ------------------------------------------- comprobantes de pago (016) ---
MAX_COMPROBANTE_BYTES = 8 * 1024 * 1024


def _ars_texto(centavos: int) -> str:
    entero, resto = divmod(max(0, int(centavos)), 100)
    return f"${entero:,}".replace(",", ".") + (f",{resto:02d}" if resto else "")


def _comprobante_pago_salida(fila: dict[str, Any] | None) -> dict[str, Any] | None:
    if not fila or not fila.get("archivo_path"):
        return None
    return {
        "id": fila.get("id"),
        "archivo_nombre": fila.get("archivo_nombre") or "comprobante",
        "mime": fila.get("mime") or "",
        "monto_centavos": int(fila.get("monto_centavos") or 0),
        "nota": fila.get("nota") or "",
        "created_at": fila.get("created_at"),
    }


def _ultimo_comprobante_pago(orden_id: str) -> dict[str, Any] | None:
    try:
        filas = _sb_get("comprobantes_pago", {
            "select": "id,archivo_path,archivo_nombre,mime,monto_centavos,nota,created_at",
            "orden_id": f"eq.{orden_id}", "order": "created_at.desc", "limit": 1,
        }) or []
    except HTTPException:
        return None
    return _comprobante_pago_salida(filas[0] if filas else None)


def _tipo_comprobante(contenido: bytes) -> tuple[str, str] | None:
    """Detecta el tipo real por firma. Devuelve (extensión, MIME) o None."""
    if contenido.startswith(b"%PDF-"):
        return "pdf", "application/pdf"
    if contenido.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", "image/png"
    if contenido.startswith(b"\xff\xd8\xff"):
        return "jpg", "image/jpeg"
    if len(contenido) > 12 and contenido[:4] == b"RIFF" and contenido[8:12] == b"WEBP":
        return "webp", "image/webp"
    return None


# ---------------------------------------------------------- estado real ---
@router.get("/api/checkout/estado/{orden_id}")
def estado_checkout(orden_id: str, request: Request, token: str = "") -> dict[str, Any]:
    _limitar(request.client.host if request.client else "?", "checkout-estado", 30)
    token = _token_acceso(request, token)
    filas = _sb_get("ordenes", {
        "select": ("id,user_id,estado,acceso_token,subtotal_centavos,descuento_centavos,"
                   "costo_envio_centavos,total_centavos,expira_at,mp_payment_id,"
                   "nombre,email,created_at,orden_items(producto_id,cantidad,precio)"),
        "id": f"eq.{orden_id.strip()}", "limit": 1,
    }) or []
    if not filas:
        raise HTTPException(status_code=404, detail="Orden inexistente.")
    o = filas[0]
    if o.get("user_id"):
        uid = _uid_desde_bearer(request.headers.get("authorization"))
        if uid != o["user_id"]:
            # 404 para no revelar existencia a terceros.
            raise HTTPException(status_code=404, detail="Orden inexistente.")
    else:
        # Invitado: solo con el token entregado al crear la orden.
        esperado = o.get("acceso_token") or ""
        if not esperado or not token or not hmac.compare_digest(str(token), str(esperado)):
            raise HTTPException(status_code=403, detail="Sin permiso sobre esa orden.")
    # Seguimiento del envío (migración 017): sin ella, la orden sigue respondiendo.
    seguimiento = None
    try:
        extra = _sb_get("ordenes", {
            "select": "transportista,tracking_codigo,tracking_url",
            "id": f"eq.{o['id']}", "limit": 1,
        }) or []
        s = extra[0] if extra else {}
        url = str(s.get("tracking_url") or "")
        seguimiento = {
            "transportista": str(s.get("transportista") or ""),
            "codigo": str(s.get("tracking_codigo") or ""),
            "url": url if url.startswith(("http://", "https://")) else "",
        }
        if not any(seguimiento.values()):
            seguimiento = None
    except HTTPException:
        seguimiento = None
    return {
        "orden_id": o["id"],
        "seguimiento": seguimiento,
        "estado": o.get("estado"),
        "subtotal_centavos": int(o.get("subtotal_centavos") or 0),
        "descuento_centavos": int(o.get("descuento_centavos") or 0),
        "costo_envio_centavos": int(o.get("costo_envio_centavos") or 0),
        "total_centavos": int(o.get("total_centavos") or 0),
        "expira_at": o.get("expira_at"),
        "mp_payment_id": o.get("mp_payment_id") or "",
        "items": o.get("orden_items") or [],
        "comprobante_pago": _ultimo_comprobante_pago(orden_id),
    }


def _estado_admite_comprobante(estado: str) -> bool:
    return str(estado or "") in {"pendiente", "pagada", "preparacion", "enviada", "entregada"}


@router.post("/api/checkout/estado/{orden_id}/comprobante-pago")
async def subir_comprobante_pago(orden_id: str, request: Request, token: str = "") -> dict[str, Any]:
    """El cliente sube su comprobante (transferencia, depósito, etc.).

    Archivo privado, validado por firma real, tope 8 MB. El staff recibe una
    notificación y ve el archivo desde Pedidos con una URL firmada.
    """
    _limitar(request.client.host if request.client else "?", "checkout-comprobante", 10)
    o = _orden_visible(orden_id, request, token)
    if not _estado_admite_comprobante(str(o.get("estado") or "")):
        raise HTTPException(status_code=409, detail="La orden ya no admite comprobantes.")
    form = await request.form()
    archivo = form.get("archivo")
    if archivo is None or not hasattr(archivo, "read"):
        raise HTTPException(status_code=400, detail="Adjuntá el comprobante (PDF o imagen).")
    contenido = await archivo.read(MAX_COMPROBANTE_BYTES + 1)
    if not contenido:
        raise HTTPException(status_code=400, detail="El archivo está vacío.")
    if len(contenido) > MAX_COMPROBANTE_BYTES:
        raise HTTPException(status_code=413, detail="El comprobante supera los 8 MB.")
    tipo = _tipo_comprobante(contenido)
    if tipo is None:
        raise HTTPException(status_code=415, detail="Formato no admitido: PDF, JPG, PNG o WebP.")
    ext, mime = tipo

    try:
        monto = int(str(form.get("monto_centavos") or o.get("total_centavos") or 0))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Monto inválido.")
    if monto < 0 or monto > 1_000_000_000_000:
        raise HTTPException(status_code=400, detail="Monto inválido.")
    nota = str(form.get("nota") or "").strip()[:500]
    nombre_original = str(getattr(archivo, "filename", "") or f"comprobante.{ext}")[:200]

    path = (f"ordenes/{o['id']}/{datetime.now(timezone.utc):%Y%m%d%H%M%S}-"
            f"{secrets.token_hex(8)}.{ext}")
    try:
        subir_archivo("comprobantes-pago", path, contenido, mime)
    except StorageError:
        print("ERROR checkout_api: no se pudo subir el comprobante de pago.")
        raise HTTPException(status_code=503, detail="No se pudo guardar el comprobante. Intentá de nuevo.")

    fila = {
        "orden_id": o["id"], "user_id": o.get("user_id"),
        "archivo_path": path, "archivo_nombre": nombre_original, "mime": mime,
        "monto_centavos": monto, "nota": nota, "subido_por": "cliente",
    }
    try:
        creados = _sb_post("comprobantes_pago", fila) or []
    except HTTPException:
        borrar_archivo("comprobantes-pago", path)
        raise HTTPException(
            status_code=503,
            detail="Falta aplicar la migración 016 en la base. Avisá al staff.",
        )
    if not creados:
        borrar_archivo("comprobantes-pago", path)
        raise HTTPException(status_code=503, detail="No se pudo registrar el comprobante.")

    comp = _comprobante_pago_salida(creados[0]) or {
        "id": "", "archivo_nombre": nombre_original, "mime": mime,
        "monto_centavos": monto, "nota": nota, "created_at": None,
    }
    nombre = str(o.get("nombre") or o.get("email") or "Un cliente").strip()[:120]
    try:
        _rpc("notificar", {
            "p_user": None,
            "p_titulo": "Comprobante de pago cargado",
            "p_mensaje": (f"{nombre} cargó un comprobante de pago para la orden "
                          f"#{str(o['id'])[:8]} por {_ars_texto(monto)}."),
            "p_dedupe": f"comprobante-pago:{comp.get('id') or path}",
        })
    except HTTPException:
        print("ERROR checkout_api: no se pudo notificar el comprobante.")
    try:
        url = firmar_archivo("comprobantes-pago", path)
    except StorageError:
        url = ""
    return {"comprobante": comp, "archivo_url": url}


@router.get("/api/checkout/estado/{orden_id}/comprobante-pago")
def ver_comprobante_pago(orden_id: str, request: Request, token: str = "") -> dict[str, Any]:
    """URL firmada del comprobante para el dueño del pedido."""
    _limitar(request.client.host if request.client else "?", "checkout-comprobante-ver", 20)
    o = _orden_visible(orden_id, request, token)
    try:
        filas = _sb_get("comprobantes_pago", {
            "select": "id,archivo_path,archivo_nombre,mime,monto_centavos,nota,created_at",
            "orden_id": f"eq.{o['id']}", "order": "created_at.desc", "limit": 1,
        }) or []
    except HTTPException:
        raise HTTPException(status_code=404, detail="Sin comprobante de pago.")
    if not filas:
        raise HTTPException(status_code=404, detail="Sin comprobante de pago.")
    fila = filas[0]
    try:
        url = firmar_archivo("comprobantes-pago", str(fila.get("archivo_path") or ""))
    except StorageError:
        raise HTTPException(status_code=503, detail="No se pudo abrir el comprobante.")
    return {"comprobante": _comprobante_pago_salida(fila), "archivo_url": url}


# ---------------------------------------------------------------- webhook ---
def _firma_mp_valida(request: Request, data_id: str) -> bool:
    """Valida x-signature según docs MP (HMAC-SHA256, comparación constante)."""
    secreto = os.getenv("MP_WEBHOOK_SECRET", "")
    if not secreto:
        return False
    cab = request.headers.get("x-signature", "")
    partes = dict(p.split("=", 1) for p in cab.split(",") if "=" in p)
    ts, v1 = partes.get("ts", ""), partes.get("v1", "")
    req_id = request.headers.get("x-request-id", "")
    if not ts or not v1 or not req_id or not data_id:
        return False
    plantilla = f"id:{data_id};request-id:{req_id};ts:{ts};"
    esperado = hmac.new(secreto.encode(), plantilla.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(esperado, v1)


def _pago_mp(payment_id: str) -> Optional[dict[str, Any]]:
    """Pago real desde la API de MP. None si no existe (nunca existirá)."""
    token = os.getenv("MERCADOPAGO_ACCESS_TOKEN", "")
    if not token:
        raise HTTPException(status_code=503, detail="Pagos no configurados.")
    try:
        r = httpx.get(f"https://api.mercadopago.com/v1/payments/{payment_id}",
                      headers={"Authorization": f"Bearer {token}"}, timeout=15.0)
    except httpx.HTTPError:
        print("ERROR checkout_api: fallo consultando pago a MP.")
        raise HTTPException(status_code=502, detail="No se pudo verificar el pago.")
    if r.status_code == 404:
        return None
    if r.status_code != 200:
        print("ERROR checkout_api: MP devolvió estado no exitoso.")
        raise HTTPException(status_code=502, detail="No se pudo verificar el pago.")
    try:
        return r.json()
    except Exception:
        raise HTTPException(status_code=502, detail="No se pudo verificar el pago.")


def _emitir_comprobante(o: dict[str, Any], pago_id: str) -> None:
    """Alta idempotente del comprobante (UNIQUE orden_id) con snapshot real.

    Si la base todavía no tiene la migración 012 (columnas snapshot), degrada
    a la forma mínima: nunca se pierde un pago acreditado por esquema.
    """
    items = []
    for i in o.get("orden_items") or []:
        prod = i.get("productos") or {}
        items.append({
            "nombre": str(prod.get("nombre") or "Producto")[:200],
            "cantidad": int(i.get("cantidad") or 1),
            "precio_unitario": float(i.get("precio") or 0),
        })
    subtotal = int(o.get("subtotal_centavos") or 0)
    descuento = int(o.get("descuento_centavos") or 0)
    costo_envio = int(o.get("costo_envio_centavos") or 0)
    total = int(o.get("total_centavos") or 0)
    fila = {
        "orden_id": o["id"],
        "numero": "HT-" + str(o["id"]).replace("-", "")[:8].upper(),
        "total_centavos": total,
        "mp_payment_id": pago_id,
        "items_snapshot": items,
        "totales_snapshot": {
            "subtotal": round(subtotal / 100, 2),
            "descuento": round(descuento / 100, 2),
            "costo_envio": round(costo_envio / 100, 2),
            "total": round(total / 100, 2),
        },
        "token_verificacion": o.get("acceso_token") or "",
    }
    try:
        _insertar_crudo("comprobantes", fila)
    except HTTPException:
        _insertar_crudo("comprobantes", {
            "orden_id": o["id"], "total_centavos": total, "mp_payment_id": pago_id,
        })


def _notificar_pago_staff(o: dict[str, Any], pago_id: str) -> None:
    """Aviso al staff: «el usuario X realizó el pago». Una fila global.

    `notificaciones.user_id = null` la ve todo el staff con permiso de lectura;
    el dedupe evita duplicados si MP reintenta el webhook o el pago se marca a
    mano. No se inventan datos: si la orden no tiene nombre, se usa el email.
    """
    nombre = str(o.get("nombre") or o.get("email") or "Un cliente").strip()[:120]
    codigo = f"#{str(o.get('id') or '')[:8]}"
    total = int(o.get("total_centavos") or 0)
    try:
        _rpc("notificar", {
            "p_user": None,
            "p_titulo": "Pago recibido",
            "p_mensaje": (f"{nombre} realizó el pago de la orden {codigo} por "
                          f"{_ars_texto(total)}. Pago MP: {pago_id}."),
            "p_dedupe": f"pago-staff:{o.get('id')}",
        })
    except HTTPException:
        print("ERROR checkout_api: no se pudo notificar el pago al staff.")


def _alertar_pago_tardio(orden_id: str, pago_id: str, estado_anterior: str) -> None:
    """Pago aprobado fuera de tiempo: avisa al staff sin tocar stock ni orden."""
    print(f"ERROR checkout_api: pago aprobado para orden {orden_id} "
          f"(estado {estado_anterior}). Requiere revisión manual.")
    try:
        staff = _sb_get("perfiles", {"select": "id", "rol": "in.(owner,admin)"}) or []
    except HTTPException:
        return
    for p in staff:
        try:
            _rpc("notificar", {
                "p_user": p["id"],
                "p_titulo": "Pago tardío a revisar",
                "p_mensaje": (f"Se acreditó el pago {pago_id} de la orden {orden_id}, "
                              f"que estaba en estado {estado_anterior}. "
                              "Revisar y resolver a mano."),
                "p_dedupe": f"pago-tardio:{orden_id}",
            })
        except HTTPException:
            continue


def _sb_borrar(tabla: str, params: dict[str, Any]) -> None:
    try:
        r = _client().delete(f"/{tabla}", params=params)
        r.raise_for_status()
    except httpx.HTTPError:
        print("ERROR checkout_api: no se pudo borrar el evento del webhook.")


@router.post("/api/webhooks/mercadopago")
async def webhook_mercadopago(request: Request) -> dict[str, Any]:
    # El evento se registra antes de procesar (idempotencia). Si el
    # procesamiento falla, se borra el registro: si no, el reintento de MP
    # se tomaría por duplicado y un pago aprobado quedaría sin confirmar.
    registro: dict[str, str] = {}
    try:
        return await _procesar_webhook_mp(request, registro)
    except Exception:
        if registro.get("evento_id"):
            _sb_borrar("eventos_webhook", {"fuente": "eq.mercadopago",
                                           "evento_id": f"eq.{registro['evento_id']}"})
        raise


async def _procesar_webhook_mp(request: Request, registro: dict[str, str]) -> dict[str, Any]:
    _limitar(request.client.host if request.client else "?", "webhook-mp", 60)
    query = dict(request.query_params)
    data_id = str(query.get("data.id") or query.get("id") or "").strip()
    tipo = str(query.get("type") or query.get("topic") or "").strip().lower()
    # MP también manda {"data":{"id":...},"type":"payment"} en el cuerpo.
    cuerpo: dict[str, Any] = {}
    if not data_id or not tipo:
        try:
            cuerpo = await request.json() or {}
        except Exception:
            cuerpo = {}
        if isinstance(cuerpo, dict):
            d = cuerpo.get("data") or {}
            if not data_id and isinstance(d, dict):
                data_id = str(d.get("id") or "").strip()
            if not tipo:
                tipo = str(cuerpo.get("type") or cuerpo.get("topic") or "").strip().lower()

    if not data_id:
        # Ping de prueba / evento sin pago: 200 para no generar reintentos.
        return {"recibido": True, "ignorado": "sin data.id"}
    if tipo and tipo not in ("payment", "payments"):
        return {"recibido": True, "ignorado": f"tipo {tipo}"}
    if not os.getenv("MP_WEBHOOK_SECRET", ""):
        # Fail-closed: sin secreto no se procesa nada (MP reintenta).
        raise HTTPException(status_code=503, detail="Webhook no configurado.")
    if not _firma_mp_valida(request, data_id):
        raise HTTPException(status_code=401, detail="Firma inválida.")

    # 1. Pago real desde la API de MP (nunca se confía en el body del webhook).
    pago = _pago_mp(data_id)
    if pago is None:
        return {"recibido": True, "ignorado": "pago inexistente en MP"}
    estado_mp = str(pago.get("status") or "").lower()
    orden_ref = str(pago.get("external_reference") or "").strip()

    # 2. Idempotencia por (pago, estado): reintentos del mismo evento → 200.
    evento_id = f"mp:{data_id}:{estado_mp or 'sin-estado'}"
    creado, _ = _insertar_crudo("eventos_webhook", {
        "fuente": "mercadopago", "evento_id": evento_id,
        "orden_id": orden_ref or None,
        "estado": estado_mp or "recibido",
        "payload": {"query": query, "status": estado_mp,
                    "payment_type": str(pago.get("payment_type_id") or ""),
                    "payment_method": str(pago.get("payment_method_id") or ""),
                    "external_reference": orden_ref},
    })
    if not creado:
        return {"recibido": True, "duplicado": True}
    registro["evento_id"] = evento_id

    if not orden_ref:
        return {"recibido": True, "ignorado": "sin external_reference"}
    filas = _sb_get("ordenes", {
        "select": ("id,user_id,estado,subtotal_centavos,descuento_centavos,"
                   "costo_envio_centavos,total_centavos,cupon_codigo,mp_payment_id,"
                   "acceso_token,nombre,email,telefono,"
                   "orden_items(producto_id,cantidad,precio,productos(nombre))"),
        "id": f"eq.{orden_ref}", "limit": 1,
    }) or []
    if not filas:
        return {"recibido": True, "ignorado": "orden inexistente"}
    o = filas[0]
    orden_id = o["id"]
    lineas = [{"producto_id": i.get("producto_id"), "cantidad": int(i.get("cantidad") or 0)}
              for i in (o.get("orden_items") or []) if i.get("producto_id")]
    _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, {"mp_payment_id": data_id})

    # 3. Verificación de monto y moneda contra la orden del servidor.
    try:
        monto_mp = _a_centavos(pago.get("transaction_amount"))
    except Exception:
        monto_mp = -1
    if str(pago.get("currency_id") or "").upper() != "ARS" \
            or monto_mp != int(o.get("total_centavos") or 0):
        print("ERROR checkout_api: monto/moneda de MP no coincide con la orden.")
        return {"recibido": True, "verificado": False,
                "motivo": "monto o moneda no coincide"}

    actual = o.get("estado")

    # 4a. Acreditado → confirma (guardas hacen el reintento seguro).
    if estado_mp == "approved":
        if actual != "pendiente":
            # Reintento de MP tras marcar pagada pero sin comprobante:
            # reintenta emisión idempotente antes de declarar duplicado.
            if actual == "pagada":
                _emitir_comprobante(o, data_id)
                _notificar_pago_staff(o, data_id)
                return {"recibido": True, "duplicado": True, "estado": actual}
            # Pago aprobado cuando la orden ya no estaba pendiente (expiró,
            # se canceló o se reembolsó): no se toca stock ni estado; se
            # alerta al staff para que lo resuelva a mano.
            _alertar_pago_tardio(orden_id, data_id, str(actual or ""))
            return {"recibido": True, "duplicado": True, "estado": actual}
        # Detalle real del medio de pago (tarjeta, transferencia, efectivo…).
        # Si la migración 015 no está aplicada, se guarda solo el id.
        detalle_pago = {
            "mp_payment_id": data_id,
            "mp_payment_type": str(pago.get("payment_type_id") or ""),
            "mp_payment_method": str(pago.get("payment_method_id") or ""),
        }
        try:
            _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, detalle_pago)
        except HTTPException:
            print("AVISO checkout_api: migración 015 pendiente; pago sin detalle de método.")
            _sb_patch("ordenes", {"id": f"eq.{orden_id}"}, {"mp_payment_id": data_id})
        # Reserva → venta: reclasifica movimientos (idempotente por filtro).
        _sb_patch("movimientos_stock",
                  {"nota": f"eq.{orden_id}", "motivo": "eq.reserva"},
                  {"motivo": "venta", "nota": f"{orden_id} mp:{data_id}"})
        # El uso del cupón recién se descuenta al acreditar.
        if (o.get("cupon_codigo") or "").strip() and int(o.get("descuento_centavos") or 0) > 0:
            try:
                _rpc("aplicar_cupon", {"p_codigo": o["cupon_codigo"].strip().upper(),
                                      "p_subtotal_centavos": int(o.get("subtotal_centavos") or 0)})
            except HTTPException:
                print("ERROR checkout_api: no se pudo aplicar cupón al acreditar.")
        try:
            _rpc("cambiar_estado_pedido", {
                "p_id": orden_id, "p_a": "pagada",
                "p_nota": f"mp:{data_id}", "p_version": None, "p_actor": None,
            })
        except HTTPException as e:
            return {"recibido": True, "duplicado": True,
                    "detalle": _mensaje_seguro(e.detail)}
        # Comprobante idempotente (UNIQUE orden_id: 409 = ya emitido).
        _emitir_comprobante(o, data_id)
        # El staff ve el pago en Notificaciones con nombre, orden y monto.
        _notificar_pago_staff(o, data_id)
        notificar_estado(o, "pagada")  # email al cliente (opcional, nunca falla)
        # Venta confirmada: recién acá se evalúa reposición (la reserva puede
        # liberarse si el pago no se completa; no se pide stock de más).
        evaluar_varios([str(i.get("producto_id")) for i in (o.get("orden_items") or [])
                        if i.get("producto_id")],
                       sb_get=_sb_get, sb_post=_sb_post, sb_patch=_sb_patch)
        if o.get("user_id"):
            try:
                _rpc("notificar", {
                    "p_user": o["user_id"], "p_titulo": "Pago acreditado",
                    "p_mensaje": f"Tu orden {orden_id} fue pagada.",
                    "p_dedupe": f"pago:{orden_id}",
                })
            except HTTPException:
                print("ERROR checkout_api: no se pudo notificar pago.")
        return {"recibido": True, "estado": "pagada"}

    # 4b. Rechazado/cancelado/expirado → libera reserva y cancela.
    if estado_mp in ("rejected", "cancelled", "expired"):
        if actual == "pendiente":
            _liberar(orden_id, lineas, "liberacion")
            try:
                _rpc("cambiar_estado_pedido", {
                    "p_id": orden_id, "p_a": "cancelada",
                    "p_nota": f"mp:{data_id} {estado_mp}", "p_version": None,
                    "p_actor": None,
                })
            except HTTPException:
                pass
            return {"recibido": True, "estado": "cancelada"}
        return {"recibido": True, "duplicado": True, "estado": actual}

    # 4c. Reembolso/contra-cargo de orden pagada → reembolsada.
    if estado_mp in ("refunded", "charged_back"):
        # También un pedido ya entregado: la devolución puede hacerse desde el
        # panel de Mercado Pago y el estado tiene que seguirla.
        if actual in ("pagada", "entregada"):
            try:
                _rpc("cambiar_estado_pedido", {
                    "p_id": orden_id, "p_a": "reembolsada",
                    "p_nota": f"mp:{data_id} {estado_mp}", "p_version": None,
                    "p_actor": None,
                })
                notificar_estado(o, "reembolsada")
            except HTTPException:
                pass
            return {"recibido": True, "estado": "reembolsada"}
        return {"recibido": True, "duplicado": True, "estado": actual}

    # 4d. Pendiente/en proceso/mediación: se deja pendiente al expirador.
    return {"recibido": True, "estado": actual, "pago": estado_mp}


# ------------------------------------------------- liberar expiradas ---
@router.post("/api/checkout/liberar-expiradas")
def liberar_expiradas(request: Request) -> dict[str, Any]:
    _limitar(request.client.host if request.client else "?", "checkout-liberar", 10)
    # Solo servidor a servidor: CRON_SECRET propio (o MP_WEBHOOK_SECRET como
    # fallback de compatibilidad). Fail-closed: sin secreto no se ejecuta.
    secreto = os.getenv("CRON_SECRET", "").strip() or os.getenv("MP_WEBHOOK_SECRET", "").strip()
    if not secreto:
        raise HTTPException(status_code=503, detail="Liberador no configurado.")
    cron = request.headers.get("x-cron-secret", "")
    if not cron or not hmac.compare_digest(str(cron), secreto):
        raise HTTPException(status_code=403, detail="Sin permiso.")
    ahora = datetime.now(timezone.utc).isoformat()
    vencidas = _sb_get("ordenes", {
        "select": "id,orden_items(producto_id,cantidad)",
        "estado": "eq.pendiente", "expira_at": f"lt.{ahora}",
        "order": "expira_at.asc", "limit": 100,
    }) or []
    liberadas = 0
    for o in vencidas:
        oid = o["id"]
        lineas = [{"producto_id": i.get("producto_id"),
                   "cantidad": int(i.get("cantidad") or 0)}
                  for i in (o.get("orden_items") or []) if i.get("producto_id")]
        try:
            _liberar(oid, lineas, "liberacion-expirada")
            _rpc("cambiar_estado_pedido", {
                "p_id": oid, "p_a": "cancelada",
                "p_nota": "expirada sin pago", "p_version": None, "p_actor": None,
            })
            liberadas += 1
        except HTTPException:
            print("ERROR checkout_api: no se pudo liberar orden expirada.")
            continue
    return {"revisadas": len(vencidas), "liberadas": liberadas}


# ------------------------------------------------------ reintentar ---
def _orden_visible(orden_id: str, request: Request, token: str = "") -> dict[str, Any]:
    """Orden si el llamante tiene el token de acceso o es el dueño (Bearer)."""
    token = _token_acceso(request, token)
    filas = _sb_get("ordenes", {
        "select": "id,user_id,estado,total_centavos,acceso_token,nombre,email",
        "id": f"eq.{orden_id.strip()}", "limit": 1,
    }) or []
    if not filas:
        raise HTTPException(status_code=404, detail="Orden inexistente.")
    o = filas[0]
    esperado = o.get("acceso_token") or ""
    if esperado and token and hmac.compare_digest(str(token), str(esperado)):
        return o
    if o.get("user_id"):
        uid = _uid_desde_bearer(request.headers.get("authorization"))
        if uid == o["user_id"]:
            return o
        raise HTTPException(status_code=404, detail="Orden inexistente.")
    raise HTTPException(status_code=403, detail="Sin permiso sobre esa orden.")


@router.post("/api/checkout/{orden_id}/reintentar")
def reintentar_checkout(orden_id: str, request: Request, token: str = "") -> dict[str, Any]:
    _limitar(request.client.host if request.client else "?", "checkout-reintentar", 10)
    o = _orden_visible(orden_id, request, token)
    if o.get("estado") not in ("pendiente", "cancelada"):
        raise HTTPException(status_code=409, detail="La orden ya no admite reintento.")
    # Líneas reales + stock vigente (evita reintentar sin reserva ni oversell).
    filas = _sb_get("ordenes", {
        "select": ("id,estado,total_centavos,costo_envio_centavos,"
                   "orden_items(producto_id,cantidad,precio)"),
        "id": f"eq.{o['id'].strip()}", "limit": 1,
    }) or []
    if not filas:
        raise HTTPException(status_code=404, detail="Orden inexistente.")
    det = filas[0]
    items = [i for i in (det.get("orden_items") or []) if i.get("producto_id")]
    if not items:
        raise HTTPException(status_code=409, detail="La orden no tiene ítems.")
    ids = sorted({str(i["producto_id"]) for i in items})
    prods = _sb_get("productos", {
        "select": "id,nombre,stock,activo,deleted_at",
        "id": f"in.({','.join(ids)})",
    }) or []
    por_id = {p["id"]: p for p in prods}
    lineas_pref = []
    for i in items:
        p = por_id.get(str(i["producto_id"]))
        if p is None or p.get("deleted_at") is not None or not p.get("activo", True):
            raise HTTPException(status_code=409, detail="Producto no disponible.")
        cant = int(i.get("cantidad") or 0)
        if int(p.get("stock") or 0) < cant and det.get("estado") == "cancelada":
            raise HTTPException(status_code=409, detail="Stock insuficiente.")
        unit_cent = _a_centavos(i.get("precio"))
        if unit_cent <= 0:
            raise HTTPException(status_code=409, detail="La orden no tiene total válido.")
        lineas_pref.append({
            "title": str(p.get("nombre") or "Producto")[:200],
            "quantity": cant, "unit_price": _a_pesos(unit_cent),
            "currency_id": "ARS",
        })
    total = int(det.get("total_centavos") or 0)
    if total <= 0:
        raise HTTPException(status_code=409, detail="La orden no tiene total válido.")
    if not _mp_habilitado():
        # Switch operativo desactivado: no se reintenta la compra online.
        raise HTTPException(status_code=503, detail="Pagos online desactivados.")
    mp_token = os.getenv("MERCADOPAGO_ACCESS_TOKEN", "")
    if not mp_token:
        raise HTTPException(status_code=503, detail="Pagos no configurados.")
    backend_base = _backend_publica_o_falla()
    # Cancelada → re-reserva stock antes de reactivar. La transición es un
    # compare-and-set (solo si sigue "cancelada"): de dos reintentos
    # simultáneos, uno solo reserva; el otro recibe 409.
    reservadas: list[dict[str, Any]] = []
    if det.get("estado") == "cancelada":
        tomada = _sb_patch("ordenes", {"id": f"eq.{det['id']}", "estado": "eq.cancelada"},
                           {"estado": "pendiente"}) or []
        if not tomada:
            raise HTTPException(status_code=409, detail="La orden ya se está reintentando.")
        reservadas = [
            {"producto_id": str(i["producto_id"]), "cantidad": int(i.get("cantidad") or 0)}
            for i in items
        ]
        _reservar(det["id"], reservadas, None)
    try:
        import mercadopago

        sdk = mercadopago.SDK(mp_token)
        front = _frontend_base()
        expira = datetime.now(timezone.utc) + timedelta(minutes=EXPIRA_MINUTOS)
        envio_pesos = _a_pesos(int(det.get("costo_envio_centavos") or 0))
        pref = {
            "items": lineas_pref,
            "shipments": {"cost": envio_pesos, "mode": "not_specified"},
            "external_reference": o["id"],
            "back_urls": {
                "success": f"{front}/checkout?orden_id={o['id']}&pago=exito",
                "failure": f"{front}/checkout?orden_id={o['id']}&pago=fallo",
                "pending": f"{front}/checkout?orden_id={o['id']}&pago=pendiente",
            },
            "notification_url": f"{backend_base}/api/webhooks/mercadopago",
            "expires": True,
            "expiration_date_to": expira.strftime("%Y-%m-%dT%H:%M:%S.000-03:00"),
            "auto_return": "approved",
        }
        resp = sdk.preference().create(pref)
        data = (resp or {}).get("response") or {}
        init_point = data.get("init_point") or data.get("sandbox_init_point") or ""
        if not init_point or not _es_url_mp(init_point):
            raise ValueError("preferencia inválida")
        cambios = {"estado": "pendiente", "expira_at": expira.isoformat()}
        if data.get("id"):
            cambios["mp_preference_id"] = str(data["id"])
        _sb_patch("ordenes", {"id": f"eq.{o['id']}"}, cambios)
    except Exception as e:
        # Sin link de pago la reserva recién tomada no se puede usar: se
        # devuelve el stock y la orden vuelve a cancelada (sin fugas).
        if reservadas:
            _liberar(det["id"], reservadas, "liberacion", None)
            try:
                _sb_patch("ordenes", {"id": f"eq.{det['id']}"}, {"estado": "cancelada"})
            except HTTPException:
                print("ERROR checkout_api: no se pudo re-cancelar la orden.")
        if isinstance(e, HTTPException):
            raise
        print("ERROR checkout_api: fallo al reintentar preferencia.")
        raise HTTPException(
            status_code=502,
            detail="No se pudo generar el link de pago. Intentá de nuevo más tarde.",
        )
    return {"init_point": init_point}


# ---------------------------------------------------- comprobantes ---


def _comprobante_de(cid: str) -> dict[str, Any]:
    """Comprobante por su id o por el id de la orden (links /pedido/:id)."""
    cid = cid.strip()
    for filtro in ({"orden_id": f"eq.{cid}"}, {"id": f"eq.{cid}"}):
        filas = _sb_get("comprobantes", {"select": "id,orden_id", "limit": 1, **filtro}) or []
        if filas:
            return filas[0]
    raise HTTPException(status_code=404, detail="Comprobante inexistente.")


@router.get("/api/comprobantes/{cid}")
def leer_comprobante(cid: str, request: Request, token: str = "") -> dict[str, Any]:
    _limitar(request.client.host if request.client else "?", "comprobante-leer", 30)
    fila = _comprobante_de(cid)
    _orden_visible(fila["orden_id"], request, token)
    c = obtener_comprobante(fila["orden_id"])
    if not c:
        raise HTTPException(status_code=404, detail="Comprobante inexistente.")
    return c


@router.get("/api/comprobantes/{cid}/pdf")
def pdf_comprobante(cid: str, request: Request, token: str = "") -> Response:
    _limitar(request.client.host if request.client else "?", "comprobante-pdf", 30)
    fila = _comprobante_de(cid)
    _orden_visible(fila["orden_id"], request, token)
    c = obtener_comprobante(fila["orden_id"])
    if not c:
        raise HTTPException(status_code=404, detail="Comprobante inexistente.")
    return Response(
        content=comprobante_pdf(c), media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=comprobante-{c.get('numero') or cid}.pdf"},
    )
