// Escena 3D del showroom. Toda la geometría es procedural: no hay modelos,
// texturas ni fuentes externas (el CSP del sitio no las permitiría).
// La escena es decorativa-informativa: los precios y nombres salen del
// catálogo real, y cada etiqueta lleva al producto o a su categoría.

import { useRef, useState, useSyncExternalStore } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Float, Grid, Html, OrbitControls } from "@react-three/drei";
import { formatearPesos } from "../../utils/dinero";
import {
  diferenciaAngular,
  posicionIsla,
  rotacionParaEnfocar,
} from "../../pages/Showroom3D/logica3d";
import useIdiomaStore, { t } from "../../store/idiomaStore";

const NIGHT = "#0a0b0d";
const GRAFITO = "#1b2028";
const METAL = "#38424f";
const ACENTO = "#38b6f5";
const ACENTO_SUAVE = "#7dd3fc";

const suscribirVisibilidad = (notificar) => {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", notificar);
  window.addEventListener("blur", notificar);
  window.addEventListener("focus", notificar);
  return () => {
    document.removeEventListener("visibilitychange", notificar);
    window.removeEventListener("blur", notificar);
    window.removeEventListener("focus", notificar);
  };
};
const visibleAhora = () =>
  typeof document === "undefined" ? true : !document.hidden;
const visibleServidor = () => true;

function Caja({ args = [1, 1, 1], posicion = [0, 0, 0], color = METAL, emision = 0 }) {
  return (
    <mesh position={posicion} castShadow>
      <boxGeometry args={args} />
      <meshStandardMaterial
        color={color}
        metalness={0.65}
        roughness={0.35}
        emissive={color}
        emissiveIntensity={emision}
      />
    </mesh>
  );
}

function Disco({ args = [0.3, 0.3, 0.08, 20], posicion = [0, 0, 0], color = ACENTO }) {
  return (
    <mesh position={posicion} rotation={[Math.PI / 2, 0, 0]} castShadow>
      <cylinderGeometry args={args} />
      <meshStandardMaterial
        color={color}
        metalness={0.5}
        roughness={0.4}
        emissive={color}
        emissiveIntensity={0.25}
      />
    </mesh>
  );
}

/** Representación 3D genérica por categoría. No es un modelo real del producto. */
function FormaProducto({ slug, activo }) {
  const brillo = activo ? 0.22 : 0;
  const cuerpo = GRAFITO;

  switch (slug) {
    case "placas-de-video":
      return (
        <group>
          <Caja args={[1.9, 0.45, 1]} color={cuerpo} emision={brillo} />
          <Disco args={[0.34, 0.34, 0.08, 20]} posicion={[-0.52, 0, 0.55]} />
          <Disco args={[0.34, 0.34, 0.08, 20]} posicion={[0.52, 0, 0.55]} />
          <Caja args={[1.9, 0.06, 0.12]} posicion={[0, 0.25, 0.4]} color={ACENTO} emision={0.4} />
        </group>
      );
    case "procesadores":
      return (
        <group>
          <Caja args={[1.25, 0.14, 1.25]} color={cuerpo} emision={brillo} />
          <Caja args={[0.8, 0.17, 0.8]} posicion={[0, 0.04, 0]} color={METAL} />
          <Caja args={[0.4, 0.03, 0.4]} posicion={[0, 0.14, 0]} color={ACENTO} emision={0.4} />
        </group>
      );
    case "motherboards":
      return (
        <group>
          <Caja args={[1.8, 0.12, 1.6]} color={cuerpo} emision={brillo} />
          <Caja args={[0.22, 0.14, 1.1]} posicion={[-0.45, 0.1, 0]} color={METAL} />
          <Caja args={[1.2, 0.06, 0.16]} posicion={[0.15, 0.1, 0.45]} color={ACENTO} emision={0.35} />
          <Caja args={[0.45, 0.2, 0.45]} posicion={[0.45, 0.16, -0.35]} color={METAL} />
        </group>
      );
    case "memorias":
      return (
        <group>
          <Caja args={[0.18, 1.15, 0.72]} posicion={[-0.38, 0.15, 0]} color={cuerpo} emision={brillo} />
          <Caja args={[0.18, 1.15, 0.72]} posicion={[0.38, 0.15, 0]} color={cuerpo} emision={brillo} />
          <Caja args={[0.2, 0.06, 0.74]} posicion={[-0.38, 0.72, 0]} color={ACENTO} emision={0.4} />
          <Caja args={[0.2, 0.06, 0.74]} posicion={[0.38, 0.72, 0]} color={ACENTO} emision={0.4} />
        </group>
      );
    case "almacenamiento":
    case "ups":
      return (
        <group>
          <Caja args={[1.6, 0.3, 1]} color={cuerpo} emision={brillo} />
          <Caja args={[0.75, 0.02, 0.4]} posicion={[0, 0.17, 0]} color={ACENTO} emision={0.35} />
        </group>
      );
    case "fuentes":
    case "pc-armadas":
      return (
        <group>
          <Caja args={[1.5, 1.2, 1.3]} color={cuerpo} emision={brillo} />
          <Disco args={[0.42, 0.42, 0.08, 20]} posicion={[0, 0, 0.68]} color={METAL} />
          <Caja args={[1.52, 0.06, 0.1]} posicion={[0, 0.55, 0.66]} color={ACENTO} emision={0.4} />
        </group>
      );
    case "gabinetes":
      return (
        <group>
          <Caja args={[1.35, 1.8, 0.1]} posicion={[-0.62, 0.25, -0.45]} color={cuerpo} emision={brillo} />
          <Caja args={[1.35, 1.8, 0.1]} posicion={[0.62, 0.25, -0.45]} color={cuerpo} emision={brillo} />
          <Caja args={[1.35, 0.12, 1]} posicion={[0, 1.13, 0]} color={METAL} />
          <Caja args={[1.35, 0.12, 1]} posicion={[0, -0.63, 0]} color={METAL} />
          <Caja args={[1.1, 0.5, 0.06]} posicion={[0, 0.25, -0.4]} color={ACENTO} emision={0.3} />
        </group>
      );
    case "monitores":
      return (
        <group>
          <Caja args={[1.9, 1.1, 0.12]} posicion={[0, 0.55, 0]} color={cuerpo} emision={brillo} />
          <Caja args={[1.68, 0.88, 0.03]} posicion={[0, 0.55, 0.08]} color={ACENTO} emision={0.25} />
          <Caja args={[0.12, 0.45, 0.12]} posicion={[0, -0.23, 0]} color={METAL} />
          <Caja args={[0.9, 0.08, 0.5]} posicion={[0, -0.46, 0]} color={METAL} />
        </group>
      );
    case "notebooks":
      return (
        <group>
          <Caja args={[1.6, 0.12, 1.05]} posicion={[0, -0.2, 0]} color={cuerpo} emision={brillo} />
          <group position={[0, 0.42, -0.5]} rotation={[-0.35, 0, 0]}>
            <Caja args={[1.6, 1, 0.1]} color={METAL} />
            <Caja args={[1.4, 0.8, 0.02]} posicion={[0, 0, 0.07]} color={ACENTO} emision={0.22} />
          </group>
        </group>
      );
    case "combos":
    case "perifericos":
      return (
        <group>
          <Caja args={[1.7, 0.14, 0.62]} color={cuerpo} emision={brillo} />
          <Caja args={[1.2, 0.03, 0.08]} posicion={[0, 0.09, 0.05]} color={ACENTO} emision={0.4} />
          <mesh position={[0, 0.1, -0.95]}>
            <sphereGeometry args={[0.24, 16, 12]} />
            <meshStandardMaterial color={METAL} metalness={0.6} roughness={0.3} />
          </mesh>
        </group>
      );
    case "mousepads":
      return (
        <group>
          <Caja args={[2, 0.06, 1.3]} color={cuerpo} emision={brillo} />
          <Caja args={[1.85, 0.02, 0.04]} posicion={[0, 0.05, 0.6]} color={ACENTO} emision={0.4} />
        </group>
      );
    case "coolers":
      return (
        <group>
          <Caja args={[1.5, 0.18, 1.5]} color={METAL} />
          <Disco args={[0.65, 0.65, 0.12, 24]} posicion={[0, 0.4, 0]} color={cuerpo} />
          <Caja args={[0.16, 0.3, 1.3]} posicion={[0, 0.16, 0]} color={ACENTO} emision={0.3} />
        </group>
      );
    case "auriculares":
      return (
        <group>
          <mesh rotation={[0, 0, 0]}>
            <torusGeometry args={[0.65, 0.1, 10, 24, Math.PI]} />
            <meshStandardMaterial color={METAL} metalness={0.6} roughness={0.35} />
          </mesh>
          <Caja args={[0.22, 0.5, 0.42]} posicion={[-0.65, -0.15, 0]} color={cuerpo} emision={brillo} />
          <Caja args={[0.22, 0.5, 0.42]} posicion={[0.65, -0.15, 0]} color={cuerpo} emision={brillo} />
        </group>
      );
    case "parlantes":
      return (
        <group>
          <mesh position={[-0.55, 0, 0]}>
            <cylinderGeometry args={[0.3, 0.36, 1, 18]} />
            <meshStandardMaterial color={cuerpo} metalness={0.5} roughness={0.45} emissive={cuerpo} emissiveIntensity={brillo} />
          </mesh>
          <mesh position={[0.55, 0, 0]}>
            <cylinderGeometry args={[0.3, 0.36, 1, 18]} />
            <meshStandardMaterial color={cuerpo} metalness={0.5} roughness={0.45} emissive={cuerpo} emissiveIntensity={brillo} />
          </mesh>
        </group>
      );
    case "sillas-gamer":
      return (
        <group>
          <Caja args={[1.1, 0.18, 1.05]} posicion={[0, -0.25, 0]} color={cuerpo} emision={brillo} />
          <Caja args={[1.05, 1.25, 0.18]} posicion={[0, 0.45, -0.45]} color={METAL} />
          <Caja args={[0.08, 0.6, 0.1]} posicion={[0, 0.1, -0.28]} color={ACENTO} emision={0.35} />
        </group>
      );
    case "webcams":
      return (
        <group>
          <Caja args={[0.9, 0.5, 0.5]} color={cuerpo} emision={brillo} />
          <Disco args={[0.22, 0.22, 0.08, 18]} posicion={[0, 0, 0.28]} color={METAL} />
          <Caja args={[0.3, 0.1, 0.35]} posicion={[0, -0.32, 0]} color={METAL} />
        </group>
      );
    default:
      return <Caja args={[1.3, 0.9, 0.9]} color={cuerpo} emision={brillo} />;
  }
}

function Nucleo({ alReiniciar }) {
  const ref = useRef();
  useFrame((_, delta) => {
    if (ref.current) ref.current.rotation.y += delta * 0.25;
  });
  return (
    <group position={[0, 1.1, 0]}>
      <mesh ref={ref} onClick={alReiniciar}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial
          color={ACENTO}
          wireframe
          emissive={ACENTO}
          emissiveIntensity={0.7}
        />
      </mesh>
      <pointLight color={ACENTO} intensity={18} distance={12} />
    </group>
  );
}

function Isla({ isla, total, activa, idioma, alSeleccionar, alElegirProducto }) {
  const [sobrevolada, setSobrevolada] = useState(false);
  const [x, , z] = posicionIsla(isla.indice, total);
  const cantidad = isla.productos.length;
  const nombre = t(idioma, `catg.${isla.slug}`);
  const etiqueta = nombre === `catg.${isla.slug}` ? isla.db : nombre;
  const resaltada = activa || sobrevolada;
  const escala = resaltada ? 1.05 : 0.88;

  return (
    <group
      position={[x, 0, z]}
      rotation={[0, (isla.indice * Math.PI * 2) / total, 0]}
      onPointerOver={() => setSobrevolada(true)}
      onPointerOut={() => setSobrevolada(false)}
    >
      <mesh position={[0, 0.05, 0]} receiveShadow>
        <cylinderGeometry args={[2.45, 2.6, 0.22, 32]} />
        <meshStandardMaterial color={GRAFITO} metalness={0.5} roughness={0.6} />
      </mesh>
      <mesh position={[0, 0.18, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <torusGeometry args={[2.42, 0.04, 8, 48]} />
        <meshStandardMaterial
          color={resaltada ? ACENTO : METAL}
          emissive={resaltada ? ACENTO : "#000000"}
          emissiveIntensity={resaltada ? 1.1 : 0}
        />
      </mesh>

      <Html center position={[0, 2.9, 0]} zIndexRange={[12, 2]}>
        <button
          type="button"
          className={`ht-3d-etiqueta${resaltada ? " activa" : ""}`}
          onClick={() => alSeleccionar(isla.indice)}
        >
          {etiqueta}
          <small>{cantidad}</small>
        </button>
      </Html>

      <group scale={escala}>
        {isla.productos.map((producto, i) => {
          const desplazamiento = (i - (cantidad - 1) / 2) * 1.45;
          const precio = Number(
            producto.precio_con_descuento ?? producto.precio ?? 0
          );
          return (
            <group key={producto.id} position={[desplazamiento, 1.05, 0]}>
              <Float speed={activa ? 1.4 : 0.8} rotationIntensity={0.25} floatIntensity={0.35}>
                <group
                  onClick={() => alElegirProducto(producto.id)}
                  onPointerOver={() => setSobrevolada(true)}
                  onPointerOut={() => setSobrevolada(false)}
                >
                  <FormaProducto slug={isla.slug} activo={resaltada} />
                </group>
              </Float>
              {activa && (
                <Html center position={[0, 1.65, 0]} zIndexRange={[11, 1]}>
                  <button
                    type="button"
                    className="ht-3d-producto"
                    onClick={() => alElegirProducto(producto.id)}
                    title={producto.nombre}
                  >
                    <span>{producto.nombre}</span>
                    {precio > 0 && <strong>{formatearPesos(precio)}</strong>}
                  </button>
                </Html>
              )}
            </group>
          );
        })}
      </group>
    </group>
  );
}

function Anillo({ islas, indiceActivo, alSeleccionar, alElegirProducto, idioma, reducido }) {
  const grupo = useRef();
  const objetivo = indiceActivo < 0 ? 0 : rotacionParaEnfocar(indiceActivo, islas.length);

  useFrame((_, delta) => {
    const actual = grupo.current?.rotation.y ?? 0;
    const paso = Math.min(1, delta * (reducido ? 12 : 2.6));
    if (grupo.current) {
      grupo.current.rotation.y = actual + diferenciaAngular(actual, objetivo) * paso;
    }
  });

  return (
    <>
      <Nucleo alReiniciar={() => alSeleccionar(-1)} />
      <group ref={grupo}>
        {islas.map((isla) => (
          <Isla
            key={isla.slug}
            isla={isla}
            total={islas.length}
            activa={isla.indice === indiceActivo}
            idioma={idioma}
            alSeleccionar={alSeleccionar}
            alElegirProducto={alElegirProducto}
          />
        ))}
      </group>
    </>
  );
}

export default function Escena3D({
  islas,
  indiceActivo,
  alSeleccionar,
  alElegirProducto,
  reducido = false,
}) {
  const idioma = useIdiomaStore((s) => s.idioma);
  const visible = useSyncExternalStore(
    suscribirVisibilidad,
    visibleAhora,
    visibleServidor
  );

  return (
    <Canvas
      className="ht-3d-canvas"
      dpr={[1, 1.5]}
      frameloop={visible ? "always" : "never"}
      camera={{ position: [0, 7, 18], fov: 50, near: 0.1, far: 120 }}
      gl={{ antialias: true, powerPreference: "high-performance" }}
    >
      <color attach="background" args={[NIGHT]} />
      <fog attach="fog" args={[NIGHT, 18, 46]} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[8, 14, 8]} intensity={1.6} />
      <pointLight position={[-12, 6, -8]} color={ACENTO_SUAVE} intensity={40} distance={30} />
      <pointLight position={[12, 5, 8]} color="#a855f7" intensity={18} distance={26} />
      <Grid
        position={[0, -0.16, 0]}
        args={[80, 80]}
        cellSize={1}
        cellThickness={0.5}
        cellColor="#1b2734"
        sectionSize={5}
        sectionThickness={1}
        sectionColor="#1d4a5e"
        fadeDistance={44}
        fadeStrength={1.4}
        infiniteGrid
      />
      <Anillo
        islas={islas}
        indiceActivo={indiceActivo}
        alSeleccionar={alSeleccionar}
        alElegirProducto={alElegirProducto}
        idioma={idioma}
        reducido={reducido}
      />
      <OrbitControls
        makeDefault
        target={[0, 1.2, 0]}
        enablePan={false}
        enableDamping
        dampingFactor={0.08}
        minDistance={8}
        maxDistance={30}
        minPolarAngle={0.35}
        maxPolarAngle={Math.PI / 2.15}
        autoRotate={indiceActivo < 0 && !reducido}
        autoRotateSpeed={0.35}
      />
    </Canvas>
  );
}

