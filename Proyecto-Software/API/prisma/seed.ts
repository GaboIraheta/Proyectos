import 'dotenv/config';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcrypt';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  EstadoDeposito,
  EstadoFinalBien,
  EstadoBien,
  EstadoNotificacion,
  EstadoPago,
  EstadoReserva,
  EstadoSolicitudVerificacion,
  ModalidadPago,
  ModuloOrigen,
  PrismaClient,
  Rol,
  TipoBien,
  TipoResena,
  UnidadCobro,
} from '../src/generated/prisma/client.js';
import { hoyEn, ZONA_HORARIA } from '../src/bienes/utils/fechas.js';
import { IMAGENES_DE_RELLENO } from './seed-imagenes.js';

const DEMO_PASSWORD = 'Demo1234!';

const USUARIOS = [
  { email: 'demo@example.com', nombreUsuario: 'demo', rol: Rol.ARRENDATARIO },
  { email: 'arrendador@example.com', nombreUsuario: 'arrendador', rol: Rol.ARRENDADOR },
  { email: 'arrendador2@example.com', nombreUsuario: 'arrendador2', rol: Rol.ARRENDADOR },
  // Usuarios de las pruebas de QA (ver DATOS_QA más abajo).
  { email: 'demo2@example.com', nombreUsuario: 'demo2', rol: Rol.ARRENDATARIO },
  { email: 'verificado@example.com', nombreUsuario: 'verificado', rol: Rol.ARRENDATARIO },
  { email: 'arrendador3@example.com', nombreUsuario: 'arrendador3', rol: Rol.ARRENDADOR },
  { email: 'arrendador4@example.com', nombreUsuario: 'arrendador4', rol: Rol.ARRENDADOR },
];

// Ids fijos para que el upsert encuentre los mismos bienes en cada corrida.
const BIENES = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    tipo: TipoBien.PROPIEDAD,
    categoria: 'Salón de eventos',
    titulo: 'Salón de eventos Las Palmas',
    descripcion: 'Salón climatizado con cocina, mobiliario y parqueo para eventos sociales.',
    precio: '80.00',
    unidadCobro: UnidadCobro.DIA,
    deposito: '0.00',
    capacidad: 150,
    condiciones: 'Entregar limpio y sin daños al finalizar el evento.',
    departamento: 'San Salvador',
    municipio: 'San Salvador',
    direccionReferencia: 'Frente al parque central',
    fotos: [
      '/uploads/bienes/salon-las-palmas-1.jpg',
      '/uploads/bienes/salon-las-palmas-2.jpg',
      '/uploads/bienes/salon-las-palmas-3.jpg',
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    tipo: TipoBien.EQUIPO,
    categoria: 'Herramientas',
    titulo: 'Taladro industrial',
    descripcion: 'Taladro percutor de uso industrial con juego de brocas.',
    precio: '12.00',
    unidadCobro: UnidadCobro.DIA,
    deposito: '25.00',
    capacidad: null,
    condiciones: 'Devolver con todas sus brocas.',
    departamento: 'La Libertad',
    municipio: 'Santa Tecla',
    direccionReferencia: null,
    fotos: ['/uploads/bienes/taladro-industrial-1.jpg'],
  },
];

// 30 bienes con títulos variados para probar la búsqueda y su paginación (DB-3.1).
const BIENES_BUSQUEDA = (
  [
    // tipo, categoría, título, descripción, precio, departamento, municipio, capacidad
    [TipoBien.PROPIEDAD, 'Casa', 'Casa de playa en El Tunco', 'Casa frente al mar con piscina y terraza amplia.', '120.00', 'La Libertad', 'Tamanique', 8],
    [TipoBien.PROPIEDAD, 'Casa', 'Casa de campo con jardín', 'Casa tranquila rodeada de árboles y con jardín privado.', '75.00', 'Santa Ana', 'Metapán', 6],
    [TipoBien.PROPIEDAD, 'Apartamento', 'Apartamento amueblado en Escalón', 'Apartamento céntrico con balcón, aire acondicionado y wifi.', '55.00', 'San Salvador', 'San Salvador', 4],
    [TipoBien.PROPIEDAD, 'Apartamento', 'Apartamento económico cerca de la universidad', 'Ideal para estudiantes, a pocos minutos del campus.', '30.00', 'La Libertad', 'Antiguo Cuscatlán', 2],
    [TipoBien.PROPIEDAD, 'Habitación', 'Habitación privada con baño', 'Habitación independiente en casa familiar y segura.', '18.00', 'San Salvador', 'Mejicanos', 1],
    [TipoBien.PROPIEDAD, 'Habitación', 'Habitación doble para viajeros', 'Cómoda habitación con dos camas y desayuno opcional.', '25.00', 'Sonsonate', 'Juayúa', 2],
    [TipoBien.PROPIEDAD, 'Salón de eventos', 'Salón para bodas Jardines del Lago', 'Salón con vista al lago, cocina y parqueo privado.', '250.00', 'Cuscatlán', 'Suchitoto', 200],
    [TipoBien.PROPIEDAD, 'Salón de eventos', 'Salón infantil Arcoíris', 'Espacio con juegos y decoración para cumpleaños.', '60.00', 'San Miguel', 'San Miguel', 40],
    [TipoBien.PROPIEDAD, 'Oficina', 'Oficina compartida en el centro', 'Puesto de trabajo con internet y sala de reuniones.', '15.00', 'San Salvador', 'San Salvador', 1],
    [TipoBien.PROPIEDAD, 'Oficina', 'Oficina ejecutiva con recepción', 'Oficina privada amueblada con servicio de recepción.', '45.00', 'La Libertad', 'Santa Tecla', 5],
    [TipoBien.PROPIEDAD, 'Local comercial', 'Local comercial sobre avenida principal', 'Local con vitrina amplia y alto tráfico peatonal.', '90.00', 'Santa Ana', 'Santa Ana', null],
    [TipoBien.PROPIEDAD, 'Bodega', 'Bodega industrial con rampa de carga', 'Bodega techada con rampa y seguridad las 24 horas.', '110.00', 'La Paz', 'Zacatecoluca', null],
    [TipoBien.PROPIEDAD, 'Bodega', 'Bodega pequeña para almacenaje', 'Espacio seco y seguro para guardar mercadería.', '20.00', 'Usulután', 'Usulután', null],
    [TipoBien.PROPIEDAD, 'Terreno', 'Terreno para ferias y eventos', 'Terreno plano con acceso vehicular y electricidad.', '70.00', 'Ahuachapán', 'Ahuachapán', null],
    [TipoBien.PROPIEDAD, 'Terreno', 'Terreno agrícola con riego', 'Parcela fértil con sistema de riego por goteo.', '35.00', 'Chalatenango', 'Chalatenango', null],
    [TipoBien.EQUIPO, 'Herramientas', 'Sierra circular profesional', 'Sierra eléctrica para madera con disco de repuesto.', '10.00', 'San Salvador', 'Soyapango', null],
    [TipoBien.EQUIPO, 'Herramientas', 'Juego de llaves y dados', 'Juego completo de herramientas para mecánica.', '6.00', 'La Libertad', 'Colón', null],
    [TipoBien.EQUIPO, 'Maquinaria de construcción', 'Mezcladora de concreto', 'Mezcladora eléctrica para obras medianas.', '40.00', 'San Salvador', 'Apopa', null],
    [TipoBien.EQUIPO, 'Maquinaria de construcción', 'Andamio metálico modular', 'Andamio resistente para trabajos en altura.', '22.00', 'Sonsonate', 'Sonsonate', null],
    [TipoBien.EQUIPO, 'Audio y sonido', 'Bocinas profesionales para eventos', 'Par de bocinas con consola y micrófonos inalámbricos.', '50.00', 'San Miguel', 'San Miguel', null],
    [TipoBien.EQUIPO, 'Audio y sonido', 'Micrófono inalámbrico de solapa', 'Micrófono para conferencias con batería recargable.', '8.00', 'San Salvador', 'Ayutuxtepeque', null],
    [TipoBien.EQUIPO, 'Video y fotografía', 'Cámara réflex con dos lentes', 'Cámara para sesiones de fotografía y video.', '35.00', 'Santa Ana', 'Santa Ana', null],
    [TipoBien.EQUIPO, 'Video y fotografía', 'Dron con cámara 4K', 'Dron estable para tomas aéreas de alta resolución.', '65.00', 'La Libertad', 'Zaragoza', null],
    [TipoBien.EQUIPO, 'Cómputo', 'Laptop para diseño gráfico', 'Computadora portátil con tarjeta gráfica dedicada.', '28.00', 'San Salvador', 'San Marcos', null],
    [TipoBien.EQUIPO, 'Cómputo', 'Proyector para presentaciones', 'Proyector portátil con cable HDMI y pantalla.', '14.00', 'Cuscatlán', 'Cojutepeque', null],
    [TipoBien.EQUIPO, 'Mobiliario para eventos', 'Sillas plegables para eventos', 'Lote de cincuenta sillas plegables de resina.', '30.00', 'San Vicente', 'San Vicente', null],
    [TipoBien.EQUIPO, 'Mobiliario para eventos', 'Mesas redondas con mantel', 'Mesas para banquetes con mantelería incluida.', '32.00', 'La Paz', 'Olocuilta', null],
    [TipoBien.EQUIPO, 'Deportes y recreación', 'Bicicletas de montaña', 'Par de bicicletas con casco para rutas de montaña.', '16.00', 'Morazán', 'Perquín', null],
    [TipoBien.EQUIPO, 'Deportes y recreación', 'Equipo de camping familiar', 'Carpa, sacos de dormir y linterna para acampar.', '20.00', 'Santa Ana', 'Metapán', null],
    [TipoBien.EQUIPO, 'Jardinería', 'Podadora de césped a gasolina', 'Podadora con bolsa recolectora para jardines grandes.', '18.00', 'La Libertad', 'Nuevo Cuscatlán', null],
  ] as const
).map(([tipo, categoria, titulo, descripcion, precio, departamento, municipio, capacidad], indice) => {
  const numero = String(indice + 1).padStart(2, '0');
  return {
    id: `20000000-0000-4000-8000-0000000000${numero}`,
    tipo,
    categoria,
    titulo,
    descripcion,
    precio,
    unidadCobro: UnidadCobro.DIA,
    deposito: '0.00',
    capacidad,
    condiciones: null,
    departamento,
    municipio,
    direccionReferencia: null,
    fotos: [`/uploads/bienes/busqueda-${numero}.jpg`],
  };
});

// Datos de prueba de H5: el primer bien tiene una reserva confirmada del
// usuario demo y un bloqueo del arrendador, sin días en común. Las fechas son
// días completos (columnas DATE) y el rango incluye el último día.
const RESERVA_CONFIRMADA = {
  id: '30000000-0000-4000-8000-000000000001',
  bienId: BIENES[0].id,
  fechaInicio: new Date('2026-12-10'),
  fechaFin: new Date('2026-12-12'),
  estado: EstadoReserva.CONFIRMADA,
};

const BLOQUEO_FECHA = {
  id: '40000000-0000-4000-8000-000000000001',
  bienId: BIENES[0].id,
  fechaInicio: new Date('2026-12-20'),
  fechaFin: new Date('2026-12-22'),
};

// Datos de prueba de H15: dos reservas finalizadas del usuario demo. Las fechas
// no tienen días en común porque reserva_sin_solape no permite solaparlas.
const RESERVA_CON_RESENA = {
  id: '50000000-0000-4000-8000-000000000001',
  bienId: BIENES[1].id,
  fechaInicio: new Date('2026-10-05'),
  fechaFin: new Date('2026-10-07'),
  estado: EstadoReserva.FINALIZADA,
};

const RESERVA_SIN_RESENA = {
  id: '50000000-0000-4000-8000-000000000002',
  bienId: BIENES[1].id,
  fechaInicio: new Date('2026-10-12'),
  fechaFin: new Date('2026-10-14'),
  estado: EstadoReserva.FINALIZADA,
};

const RESENA_BIEN = {
  reservaId: RESERVA_CON_RESENA.id,
  tipo: TipoResena.BIEN,
  puntuacion: 4,
  comentario: 'Funcionó bien y lo entregaron a tiempo.',
};

// Datos de prueba del panel de reportes (DB-23.1, H23 a H26). Las fechas son
// relativas al día de carga para que los periodos de 30, 90 y 365 días den
// siempre los mismos totales; cada corrida del seed las actualiza.
const MS_POR_DIA = 24 * 60 * 60 * 1000;

// Instante de hace n días, para fecha_hora de pagos y fecha_resolucion.
const haceDias = (n: number) => new Date(Date.now() - n * MS_POR_DIA);

// Día calendario de hoy menos n días, a medianoche UTC, para columnas DATE.
// "Hoy" es el día de El Salvador, el mismo que usan los reportes (BE-23.1): con
// el día de UTC, un seed cargado entre las 18:00 y la medianoche quedaba corrido
// un día y los criterios de H24 y H25 no se cumplían.
const diaHace = (n: number) => {
  const hoy = hoyEn(ZONA_HORARIA);
  return new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() - n));
};

const idIngresos = (prefijo: string, n: number) =>
  `${prefijo}-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Bien n: 00000000-0000-4000-8000-00000000000n. Los bienes 1 a 4 son del
// arrendador A y el 5 del arrendador B. Todos nacen ACTIVA (el default).
const BIENES_INGRESOS = (
  [
    // arrendador, tipo, categoría, título, descripción, precio, depósito
    ['arrendador@example.com', TipoBien.PROPIEDAD, 'Salón de eventos', 'Salón de eventos', 'Salón amplio para eventos sociales y corporativos.', '25.00', '50.00'],
    ['arrendador@example.com', TipoBien.EQUIPO, 'Herramientas', 'Taladro industrial', 'Taladro percutor de uso industrial con juego de brocas.', '16.00', '25.00'],
    ['arrendador@example.com', TipoBien.EQUIPO, 'Cómputo', 'Proyector 4K', 'Proyector 4K con cable HDMI y pantalla portátil.', '20.00', '0.00'],
    ['arrendador@example.com', TipoBien.EQUIPO, 'Audio y sonido', 'Mesa de sonido', 'Mesa de sonido de ocho canales con cables.', '30.00', '0.00'],
    ['arrendador2@example.com', TipoBien.EQUIPO, 'Video y fotografía', 'Cámara 360', 'Cámara 360 con trípode y estuche.', '40.00', '0.00'],
  ] as const
).map(([email, tipo, categoria, titulo, descripcion, precio, deposito], indice) => ({
  email,
  id: idIngresos('00000000', indice + 1),
  tipo,
  categoria,
  titulo,
  descripcion,
  precio,
  unidadCobro: UnidadCobro.DIA,
  deposito,
  capacidad: null,
  condiciones: null,
  departamento: 'San Salvador',
  municipio: 'San Salvador',
  direccionReferencia: null,
}));

// Reserva Rn: 10000000-0000-4000-8000-00000000000n, siempre del usuario demo.
// El pago y el depósito siguen el mismo patrón con los prefijos 60000000,
// 70000000 y 80000000 (comprobante). Importes de depósito que la spec no fija:
// R4 usa 25.00 (el depósito del Taladro) y R3 y R5 no tienen depósito.
const RESERVAS_INGRESOS = [
  {
    n: 1,
    bien: 1,
    estado: EstadoReserva.FINALIZADA,
    inicio: 29,
    fin: 25,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '100.00', deposito: '50.00', hace: 29 },
    depositoResuelto: { estado: EstadoDeposito.RETENIDO, retenido: '50.00', hace: 24, justificacion: 'Daños en el mobiliario.' },
  },
  {
    n: 2,
    bien: 1,
    estado: EstadoReserva.FINALIZADA,
    inicio: 19,
    fin: 15,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '150.00', deposito: '60.00', hace: 20 },
    depositoResuelto: { estado: EstadoDeposito.LIBERADO, retenido: '0.00', hace: 14, justificacion: null },
  },
  {
    n: 3,
    bien: 1,
    estado: EstadoReserva.CANCELADA,
    inicio: 9,
    fin: 0,
    pago: { estado: EstadoPago.SIMULADO_RECHAZADO, alquiler: '200.00', deposito: '0.00', hace: 5 },
    depositoResuelto: null,
  },
  {
    n: 4,
    bien: 2,
    estado: EstadoReserva.FINALIZADA,
    inicio: 104,
    fin: 100,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '80.00', deposito: '25.00', hace: 105 },
    depositoResuelto: { estado: EstadoDeposito.PARCIALMENTE_RETENIDO, retenido: '15.00', hace: 99, justificacion: 'Faltaron dos brocas.' },
  },
  {
    n: 5,
    bien: 5,
    estado: EstadoReserva.CONFIRMADA,
    inicio: 29,
    fin: 0,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '500.00', deposito: '0.00', hace: 10 },
    depositoResuelto: null,
  },
];

// Datos de prueba de ocupación (DB-24.1, H24), sobre los bienes de arriba. Con el
// periodo ULTIMO_MES (de hoy-29 a hoy) la tasa esperada es:
//   Bien 1: 10 días ocupados (R1 y R2) de 20 disponibles (30 menos 10 bloqueados) = 50.0 %
//   Bien 2: bloqueado todo el periodo, 0 disponibles: "Sin días disponibles"
//   Bien 3: sin reservas ni bloqueos, 0 de 30 = 0.0 %
//   Bien 4: 30 de 30 = 100.0 %
//   Bien 5: pertenece al arrendador B y no aparece para el A
// Reserva Rn: 10000000-0000-4000-8000-00000000000n (R1 a R5 son las de arriba).
// Las EN_COLA, RECHAZADA y CANCELADA no cuentan como ocupadas y pueden solaparse.
const RESERVAS_OCUPACION = [
  { n: 6, bien: 1, estado: EstadoReserva.EN_COLA, inicio: 9, fin: 6 },
  { n: 7, bien: 1, estado: EstadoReserva.RECHAZADA, inicio: 5, fin: 2 },
  { n: 8, bien: 4, estado: EstadoReserva.FINALIZADA, inicio: 29, fin: 12 },
  { n: 9, bien: 4, estado: EstadoReserva.EN_CURSO, inicio: 11, fin: 0 },
  // Reserva terminada del Bien 5 para su reseña (DB-25.1). R5 es CONFIRMADA de
  // hoy-29 a hoy, y reserva_sin_solape no deja solapar una FINALIZADA, así que R10
  // va antes. Este bloque corre después del de R5, que es el que mueve sus fechas.
  { n: 10, bien: 5, estado: EstadoReserva.FINALIZADA, inicio: 64, fin: 60 },
];

// Bloqueo n: 41000000-0000-4000-8000-00000000000n (el 40000000 es el de H5).
const BLOQUEOS_OCUPACION = [
  { n: 1, bien: 1, inicio: 9, fin: 0 },
  { n: 2, bien: 2, inicio: 29, fin: 0 },
];

// Reseñas de prueba (DB-25.1, H25), todas del usuario demo sobre reservas
// FINALIZADA. Promedio de las reseñas tipo BIEN, por periodo (fecha de fin de la
// reserva dentro del periodo):
//   ULTIMO_MES:  Bien 1 = 4.5 con 2 reseñas (R1 y R2); Bien 4 = 3.0 con 1 (R8);
//                Bien 2 y Bien 3 sin calificaciones
//   ULTIMO_ANIO: además Bien 2 = 5.0 con 1 reseña (R4)
//   Bien 5 (arrendador B) = 2.0 con 1 reseña (R10); no aparece para el A
// La reseña tipo ARRENDADOR de 1 sobre R1 no entra en ningún promedio de bienes.
// Una reserva puede tener una reseña por tipo, y las reseñas no se editan.
const RESENAS_PANEL = [
  { reserva: 1, tipo: TipoResena.BIEN, puntuacion: 5, comentario: 'Excelente salón, tal como se describe.' },
  { reserva: 1, tipo: TipoResena.ARRENDADOR, puntuacion: 1, comentario: 'La atención del arrendador fue mala.' },
  { reserva: 2, tipo: TipoResena.BIEN, puntuacion: 4, comentario: 'Muy bueno, con detalles menores.' },
  { reserva: 8, tipo: TipoResena.BIEN, puntuacion: 3, comentario: 'Cumple, pero le falta mantenimiento.' },
  { reserva: 4, tipo: TipoResena.BIEN, puntuacion: 5, comentario: 'Funcionó perfecto.' },
  { reserva: 10, tipo: TipoResena.BIEN, puntuacion: 2, comentario: 'No era lo que esperaba.' },
];

const SOLICITUD = {
  moduloOrigen: ModuloOrigen.RESERVAS,
  titulo: 'Nueva solicitud de reserva',
  tipoReferencia: 'RESERVA_SOLICITADA',
};

const PAGO = {
  moduloOrigen: ModuloOrigen.PAGOS,
  titulo: 'Pago recibido',
  tipoReferencia: 'PAGO_APROBADO',
};

// Todos llevan referencia fija para que el índice único permita repetir el seed.
const AVISOS = [
  {
    ...SOLICITUD,
    email: 'arrendador@example.com',
    mensaje: 'demo solicitó Casa de playa del 10/12/2026 al 12/12/2026.',
    referenciaId: '00000000-0000-4000-8000-000000000001',
    estado: EstadoNotificacion.NO_LEIDA,
  },
  {
    ...SOLICITUD,
    email: 'arrendador@example.com',
    mensaje: 'demo solicitó Taladro percutor del 15/12/2026 al 16/12/2026.',
    referenciaId: '00000000-0000-4000-8000-000000000002',
    estado: EstadoNotificacion.NO_LEIDA,
  },
  {
    ...PAGO,
    email: 'arrendador@example.com',
    mensaje: 'Se aprobó el pago de $125.00 de demo por Casa de playa.',
    referenciaId: '00000000-0000-4000-8000-000000000003',
    estado: EstadoNotificacion.NO_LEIDA,
  },
  {
    ...SOLICITUD,
    email: 'arrendador@example.com',
    mensaje: 'demo solicitó Cámara réflex del 01/11/2026 al 03/11/2026.',
    referenciaId: '00000000-0000-4000-8000-000000000004',
    estado: EstadoNotificacion.LEIDA,
  },
  {
    ...PAGO,
    email: 'arrendador@example.com',
    mensaje: 'Se aprobó el pago de $40.00 de demo por Cámara réflex.',
    referenciaId: '00000000-0000-4000-8000-000000000005',
    estado: EstadoNotificacion.LEIDA,
  },
  {
    email: 'demo@example.com',
    moduloOrigen: ModuloOrigen.PAGOS,
    titulo: 'Depósito resuelto',
    mensaje: 'Tu depósito de $20.00 por Cámara réflex fue liberado ($20.00).',
    tipoReferencia: 'DEPOSITO_RESUELTO',
    referenciaId: '00000000-0000-4000-8000-000000000006',
    estado: EstadoNotificacion.NO_LEIDA,
  },
];

// ---------------------------------------------------------------------------
// Datos de prueba para las tasks de QA (QA-0.1 a QA-27.1). Complementan lo de
// arriba sin tocarlo: todo cuelga de usuarios y bienes nuevos para que los
// paneles de reportes del arrendador A (H23 a H26) conserven sus totales.
//
// Usuarios (todos con DEMO_PASSWORD):
//   demo                   arrendatario sin verificar (sin solicitudes)
//   demo2                  arrendatario con verificación RECHAZADA (con motivo)
//   verificado             arrendatario con verificación APROBADA
//   arrendador, arrendador2  arrendadores sin verificar
//   arrendador3            arrendador verificado, dueño de los bienes QA
//   arrendador4            arrendador sin bienes, reservas ni avisos (estados vacíos)
//
// Bienes QA (arrendador3), ids 90000000-...-n:
//   1 NOCHE, 2 SEMANA, 3 HORA         unidades de cobro para H8-1
//   4                                 INACTIVA (H2-2, H13-2)
//   5                                 «Solo usuarios verificados» (H6-5, H19)
//   6                                 título que empieza con «=» (H26-2, CSV)
//   7                                 calendario con 40 reservas y 10 bloqueos (H5-3, H27)
//   8 a 12                            reservas con depósito en cada estado (H10 a H12)
//   13 y 14                           reseñas BIEN con el mismo promedio y títulos
//                                     que se ordenan distinto con y sin tildes (H25-2)
//
// Las reservas EN_CURSO vencidas (R1 y R2) y los depósitos PENDIENTE con el plazo
// vencido (R4) son la entrada de las tareas diarias de H10 y H11: apenas corre la
// tarea (TAREA_RESERVAS_ACTIVA) las cierra y libera, y volver a correr el seed
// las deja de nuevo como estaban. Con TAREA_RESERVAS_ACTIVA=false se pueden
// ejecutar a mano. Lo mismo pasa con las solicitudes EN_COLA y la cola de
// reservas (COLA_RESERVAS_ACTIVA).
// ---------------------------------------------------------------------------
const EMAIL_ARRENDADOR_QA = 'arrendador3@example.com';

// Estado de verificación = el de la solicitud más reciente (DB-17.1).
const SOLICITUDES_QA = [
  { n: 1, email: 'verificado@example.com', estado: EstadoSolicitudVerificacion.APROBADA, motivo: null, nombreArchivo: 'cedula-verificado.pdf' },
  { n: 2, email: 'arrendador3@example.com', estado: EstadoSolicitudVerificacion.APROBADA, motivo: null, nombreArchivo: 'dui-arrendador3.pdf' },
  { n: 3, email: 'demo2@example.com', estado: EstadoSolicitudVerificacion.RECHAZADA, motivo: 'Documento no válido (revisión simulada).', nombreArchivo: 'documento-demo2.pdf' },
] as const;

const BIENES_QA = (
  [
    // n, tipo, categoría, título, descripción, precio, unidad, depósito, capacidad, estado, solo verificados
    [1, TipoBien.PROPIEDAD, 'Casa', 'Cabaña en el lago por noche', 'Cabaña con muelle privado, cobrada por noche.', '90.00', UnidadCobro.NOCHE, '0.00', 6, EstadoBien.ACTIVA, false],
    [2, TipoBien.PROPIEDAD, 'Casa', 'Casa de verano por semana', 'Casa amplia con piscina, cobrada por semana.', '450.00', UnidadCobro.SEMANA, '100.00', 10, EstadoBien.ACTIVA, false],
    [3, TipoBien.PROPIEDAD, 'Salón de eventos', 'Sala de reuniones por hora', 'Sala equipada con proyector, cobrada por hora.', '15.00', UnidadCobro.HORA, '0.00', 12, EstadoBien.ACTIVA, false],
    [4, TipoBien.EQUIPO, 'Herramientas', 'Compresor de aire pausado', 'Publicación pausada por el arrendador (bien inactivo).', '14.00', UnidadCobro.DIA, '20.00', null, EstadoBien.INACTIVA, false],
    [5, TipoBien.EQUIPO, 'Audio y sonido', 'Consola de DJ solo verificados', 'Consola profesional que solo se alquila a usuarios verificados.', '35.00', UnidadCobro.DIA, '40.00', null, EstadoBien.ACTIVA, true],
    [6, TipoBien.EQUIPO, 'Audio y sonido', '=Parlante inalámbrico', 'Título que empieza con signo igual para probar el CSV.', '9.00', UnidadCobro.DIA, '0.00', null, EstadoBien.ACTIVA, false],
    [7, TipoBien.PROPIEDAD, 'Salón de eventos', 'Salón con calendario lleno', 'Salón con 40 reservas y 10 bloqueos para probar el calendario.', '40.00', UnidadCobro.DIA, '0.00', 80, EstadoBien.ACTIVA, false],
    [8, TipoBien.EQUIPO, 'Herramientas', 'Hidrolavadora con depósito', 'Hidrolavadora de alta presión con depósito de garantía.', '18.00', UnidadCobro.DIA, '40.00', null, EstadoBien.ACTIVA, false],
    [9, TipoBien.EQUIPO, 'Herramientas', 'Taladro de banco sin depósito', 'Taladro de banco que se alquila sin depósito.', '12.00', UnidadCobro.DIA, '0.00', null, EstadoBien.ACTIVA, false],
    [10, TipoBien.EQUIPO, 'Herramientas', 'Escalera telescópica', 'Escalera de aluminio de seis metros.', '8.00', UnidadCobro.DIA, '30.00', null, EstadoBien.ACTIVA, false],
    [11, TipoBien.EQUIPO, 'Maquinaria de construcción', 'Generador eléctrico', 'Generador de cinco kilovatios con extensión.', '45.00', UnidadCobro.DIA, '50.00', null, EstadoBien.ACTIVA, false],
    [12, TipoBien.EQUIPO, 'Maquinaria de construcción', 'Mezcladora pequeña', 'Mezcladora para trabajos de albañilería menores.', '20.00', UnidadCobro.DIA, '25.00', null, EstadoBien.ACTIVA, false],
    [13, TipoBien.EQUIPO, 'Mobiliario para eventos', 'Árbol de luces para eventos', 'Estructura decorativa con luces para fiestas.', '12.00', UnidadCobro.DIA, '0.00', null, EstadoBien.ACTIVA, false],
    [14, TipoBien.EQUIPO, 'Herramientas', 'Banco de trabajo plegable', 'Banco de trabajo con prensa y patas plegables.', '10.00', UnidadCobro.DIA, '0.00', null, EstadoBien.ACTIVA, false],
  ] as const
).map(([n, tipo, categoria, titulo, descripcion, precio, unidadCobro, deposito, capacidad, estado, soloVerificados]) => ({
  id: idIngresos('90000000', n),
  tipo,
  categoria,
  titulo,
  descripcion,
  precio,
  unidadCobro,
  deposito,
  capacidad,
  condiciones: null,
  departamento: 'San Salvador',
  municipio: 'San Salvador',
  direccionReferencia: null,
  estado,
  soloVerificados,
}));

const idQa = (n: number) => idIngresos('a0000000', n);

type ReservaQa = {
  n: number;
  bien: number;
  arrendatario: string;
  estado: EstadoReserva;
  // Días antes de hoy; un negativo es en el futuro (inicio >= fin).
  inicio: number;
  fin: number;
  cierreAutomatico?: boolean;
  // Con devolución registrada por el arrendador (solo FINALIZADA).
  devolucion?: boolean;
  pago?: { estado: EstadoPago; alquiler: string; deposito: string; hace: number };
  deposito?: {
    estado: EstadoDeposito;
    retenido: string;
    automatica: boolean;
    // Hace cuántos días se resolvió; null si sigue PENDIENTE.
    resueltoHace: number | null;
  };
  resena?: { puntuacion: number; comentario: string };
};

const RESERVAS_QA: ReservaQa[] = [
  // R1 (H10-4): EN_CURSO con el fin vencido hace 3 días y depósito. La tarea
  // diaria la cierra, libera el depósito y avisa al arrendatario.
  {
    n: 1, bien: 8, arrendatario: 'demo@example.com', estado: EstadoReserva.EN_CURSO, inicio: 5, fin: 3,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '54.00', deposito: '40.00', hace: 6 },
    deposito: { estado: EstadoDeposito.PENDIENTE, retenido: '0.00', automatica: false, resueltoHace: null },
  },
  // R2 (H10-4): igual, pero sin depósito (D-F04 anticipa que no llega el aviso).
  {
    n: 2, bien: 9, arrendatario: 'demo2@example.com', estado: EstadoReserva.EN_CURSO, inicio: 4, fin: 3,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '24.00', deposito: '0.00', hace: 5 },
  },
  // R3 (H11-1, H12-1, H15-1, H16-1): FINALIZADA hace 2 días (dentro de los 14 de
  // las reseñas), sin reseñas y con el depósito PENDIENTE dentro de su plazo.
  {
    n: 3, bien: 10, arrendatario: 'verificado@example.com', estado: EstadoReserva.FINALIZADA, inicio: 4, fin: 2, devolucion: true,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '24.00', deposito: '30.00', hace: 5 },
    deposito: { estado: EstadoDeposito.PENDIENTE, retenido: '0.00', automatica: false, resueltoHace: null },
  },
  // R4 (H11-5): FINALIZADA hace 6 días con el depósito PENDIENTE y el plazo de
  // 3 días ya vencido. La tarea diaria lo libera.
  {
    n: 4, bien: 11, arrendatario: 'demo@example.com', estado: EstadoReserva.FINALIZADA, inicio: 8, fin: 6, devolucion: true,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '135.00', deposito: '50.00', hace: 9 },
    deposito: { estado: EstadoDeposito.PENDIENTE, retenido: '0.00', automatica: false, resueltoHace: null },
  },
  // R5 (H12-2): cerrada automáticamente, con el depósito ya liberado por el sistema.
  {
    n: 5, bien: 12, arrendatario: 'demo2@example.com', estado: EstadoReserva.FINALIZADA, inicio: 10, fin: 8, cierreAutomatico: true,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '60.00', deposito: '25.00', hace: 11 },
    deposito: { estado: EstadoDeposito.LIBERADO, retenido: '0.00', automatica: true, resueltoHace: 5 },
  },
  // R6 (H9-2): CONFIRMADA con el pago PENDIENTE (sin comprobante), de un bien
  // «Solo usuarios verificados» reservado por un usuario verificado.
  {
    n: 6, bien: 5, arrendatario: 'verificado@example.com', estado: EstadoReserva.CONFIRMADA, inicio: -15, fin: -16,
    pago: { estado: EstadoPago.PENDIENTE, alquiler: '70.00', deposito: '40.00', hace: 0 },
  },
  // R7 a R9 (H8-1, H8-5): CONFIRMADAS sin pago, una por unidad de cobro, de demo2.
  // demo intenta pagarlas para probar el acceso a reservas ajenas.
  { n: 7, bien: 1, arrendatario: 'demo2@example.com', estado: EstadoReserva.CONFIRMADA, inicio: -20, fin: -22 },
  { n: 8, bien: 2, arrendatario: 'demo2@example.com', estado: EstadoReserva.CONFIRMADA, inicio: -30, fin: -36 },
  { n: 9, bien: 3, arrendatario: 'demo2@example.com', estado: EstadoReserva.CONFIRMADA, inicio: -25, fin: -25 },
  // R10 y R11 (H25-2): dos bienes con el mismo promedio (4.0) dentro del mes. Sus
  // títulos se ordenan «Árbol» antes que «Banco» solo si se ignoran las tildes.
  {
    n: 10, bien: 13, arrendatario: 'demo2@example.com', estado: EstadoReserva.FINALIZADA, inicio: 12, fin: 10, devolucion: true,
    resena: { puntuacion: 4, comentario: 'Bonito y funcional.' },
  },
  {
    n: 11, bien: 14, arrendatario: 'verificado@example.com', estado: EstadoReserva.FINALIZADA, inicio: 14, fin: 12, devolucion: true,
    resena: { puntuacion: 4, comentario: 'Cumple lo prometido.' },
  },
  // R20 a R23 (demostración): reservas del usuario demo para recorrer el flujo
  // completo sin depender de las de QA. Todas son del arrendador3 y no tocan los
  // paneles del arrendador A.
  // R20 (H8, H9, H14): CONFIRMADA por 3 noches, sin pago. Al pagarla (cobro por
  // noche) se genera el comprobante.
  { n: 20, bien: 1, arrendatario: 'demo@example.com', estado: EstadoReserva.CONFIRMADA, inicio: -50, fin: -52 },
  // R21 (H8): CONFIRMADA de un día en un bien cobrado por hora, sin pago.
  { n: 21, bien: 3, arrendatario: 'demo@example.com', estado: EstadoReserva.CONFIRMADA, inicio: -40, fin: -40 },
  // R22 (H10, H11, H12): EN_CURSO que termina mañana, pagada y con depósito
  // PENDIENTE. El arrendador3 registra la devolución y resuelve el depósito.
  {
    n: 22, bien: 12, arrendatario: 'demo@example.com', estado: EstadoReserva.EN_CURSO, inicio: 1, fin: -1,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '60.00', deposito: '25.00', hace: 2 },
    deposito: { estado: EstadoDeposito.PENDIENTE, retenido: '0.00', automatica: false, resueltoHace: null },
  },
  // R23 (H15, H16): FINALIZADA hace 3 días con devolución y sin reseñas: demo
  // califica el bien y al arrendador, y el arrendador3 califica a demo.
  {
    n: 23, bien: 13, arrendatario: 'demo@example.com', estado: EstadoReserva.FINALIZADA, inicio: 5, fin: 3, devolucion: true,
    pago: { estado: EstadoPago.SIMULADO_EXITOSO, alquiler: '36.00', deposito: '0.00', hace: 6 },
  },
  // R100 a R139 (H5-3, H27): 40 reservas de un día en el Bien 7, cada 4 días a
  // partir de dentro de 3 días. Van de la más cercana a la más lejana.
  ...Array.from({ length: 40 }, (_, k): ReservaQa => ({
    n: 100 + k,
    bien: 7,
    arrendatario: ['demo@example.com', 'demo2@example.com', 'verificado@example.com'][k % 3],
    estado: EstadoReserva.CONFIRMADA,
    inicio: -(3 + 4 * k),
    fin: -(3 + 4 * k),
  })),
];

// Bloqueos QA n: a4000000-0000-4000-8000-00000000000n. Diez días sueltos del
// Bien 7, intercalados entre las reservas anteriores.
const BLOQUEOS_QA = Array.from({ length: 10 }, (_, k) => ({
  n: k + 1,
  bien: 7,
  dia: -(5 + 4 * k),
}));

// 25 avisos del arrendador3 (10 sin leer y 15 leídos) para probar «Cargar más».
const AVISOS_QA = Array.from({ length: 25 }, (_, k) => ({
  ...SOLICITUD,
  email: EMAIL_ARRENDADOR_QA,
  mensaje: `verificado solicitó Salón con calendario lleno (aviso de prueba ${k + 1}).`,
  referenciaId: idIngresos('c0000000', k + 1),
  estado: k < 10 ? EstadoNotificacion.NO_LEIDA : EstadoNotificacion.LEIDA,
  // El más reciente es el 1.
  creadaEn: new Date(Date.now() - (k + 1) * 60 * 60 * 1000),
}));

// ---------------------------------------------------------------------------
// Datos para la demostración de todas las historias (ver docs/10-datos-de-demostracion.md).
// Completan lo que faltaba para H13, H14, H15, H16, H18 y H22: conversaciones con
// mensajes, reseñas del arrendador y del arrendatario, y avisos de mensajería,
// verificación, pagos y depósitos. Las reservas R20 a R23 de RESERVAS_QA cubren
// el pago, la devolución, el depósito y las calificaciones del usuario demo.
// ---------------------------------------------------------------------------
const horasAtras = (horas: number) => new Date(Date.now() - horas * 60 * 60 * 1000);

// Cada mensaje genera un aviso para el otro participante (H13, H14). Los avisos
// de los mensajes más recientes quedan sin leer; el resto, leídos.
type MensajeDemo = { de: 'arrendatario' | 'arrendador'; contenido: string; hace: number; leido: boolean };
type ConversacionDemo = {
  n: number;
  // Un bien de arrendador (A o B) o de QA (arrendador3), y el arrendatario.
  bienId: string;
  arrendador: string;
  arrendatario: string;
  // Reserva de QA (R<n>) o de ingresos (10000000-…); null en una consulta previa (H13).
  reservaId: string | null;
  titulo: string;
  mensajes: MensajeDemo[];
};

const CONVERSACIONES_DEMO: ConversacionDemo[] = [
  {
    // H13: consulta de demo sobre el Taladro industrial, antes de reservar.
    n: 1,
    bienId: BIENES[1].id,
    arrendador: 'arrendador@example.com',
    arrendatario: 'demo@example.com',
    reservaId: null,
    titulo: 'Nuevo mensaje',
    mensajes: [
      { de: 'arrendatario', contenido: 'Hola, ¿el taladro incluye el juego completo de brocas?', hace: 30, leido: true },
      { de: 'arrendador', contenido: 'Sí, incluye 12 brocas para concreto y metal.', hace: 28, leido: true },
      { de: 'arrendatario', contenido: 'Perfecto, lo solicitaré para el fin de semana.', hace: 27, leido: false },
    ],
  },
  {
    // H13: consulta de un usuario verificado sin respuesta todavía.
    n: 2,
    bienId: idIngresos('90000000', 1),
    arrendador: EMAIL_ARRENDADOR_QA,
    arrendatario: 'verificado@example.com',
    reservaId: null,
    titulo: 'Nuevo mensaje',
    mensajes: [
      { de: 'arrendatario', contenido: '¿Se aceptan mascotas pequeñas en la cabaña?', hace: 5, leido: false },
    ],
  },
  {
    // H14: coordinación de la entrega de la reserva R20 (demo, Cabaña en el lago).
    n: 3,
    bienId: idIngresos('90000000', 1),
    arrendador: EMAIL_ARRENDADOR_QA,
    arrendatario: 'demo@example.com',
    reservaId: idQa(20),
    titulo: 'Mensaje sobre la entrega',
    mensajes: [
      { de: 'arrendador', contenido: 'Coordinemos la entrega de las llaves de la cabaña.', hace: 20, leido: true },
      { de: 'arrendatario', contenido: '¿Puedo recibirlas el día anterior a las 3 p. m.?', hace: 18, leido: true },
      { de: 'arrendador', contenido: 'Sí, te espero en el portón principal.', hace: 17, leido: false },
    ],
  },
  {
    // H14: coordinación sobre la reserva R5 de demo con el arrendador2.
    n: 4,
    bienId: idIngresos('00000000', 5),
    arrendador: 'arrendador2@example.com',
    arrendatario: 'demo@example.com',
    reservaId: idIngresos('10000000', 5),
    titulo: 'Mensaje sobre la entrega',
    mensajes: [
      { de: 'arrendatario', contenido: '¿A qué hora puedo pasar por la cámara?', hace: 12, leido: true },
      { de: 'arrendador', contenido: 'Desde las 9 a. m. en mi oficina de San Salvador.', hace: 11, leido: false },
    ],
  },
];

// Reseñas de la demostración sobre R10 de QA (demo2, Árbol de luces): el
// arrendatario califica al arrendador y el arrendador califica al arrendatario
// (H15, H16). La de tipo BIEN ya existe. Las de tipo ARRENDADOR y ARRENDATARIO no
// entran en el promedio de los bienes (H25).
const RESENAS_DEMO = [
  { reserva: 10, tipo: TipoResena.ARRENDADOR, autor: 'demo2@example.com', puntuacion: 5, comentario: 'Muy atento y puntual con la entrega.' },
  { reserva: 10, tipo: TipoResena.ARRENDATARIO, autor: EMAIL_ARRENDADOR_QA, puntuacion: 5, comentario: 'Cuidó el bien y lo devolvió a tiempo.' },
] as const;

// Avisos que no genera ninguna otra parte del seed: resultado de la verificación
// (H18), depósito resuelto (H22) y pago recibido (H22).
const AVISOS_DEMO = [
  {
    email: 'verificado@example.com',
    moduloOrigen: ModuloOrigen.VERIFICACION,
    titulo: 'Resultado de tu verificación',
    mensaje: 'Tu documento fue aprobado. Ya estás verificado.',
    tipoReferencia: 'SOLICITUD_VERIFICACION',
    referenciaId: idIngresos('b0000000', 1),
    estado: EstadoNotificacion.LEIDA,
    hace: 24,
  },
  {
    email: EMAIL_ARRENDADOR_QA,
    moduloOrigen: ModuloOrigen.VERIFICACION,
    titulo: 'Resultado de tu verificación',
    mensaje: 'Tu documento fue aprobado. Ya estás verificado.',
    tipoReferencia: 'SOLICITUD_VERIFICACION',
    referenciaId: idIngresos('b0000000', 2),
    estado: EstadoNotificacion.LEIDA,
    hace: 24,
  },
  {
    email: 'demo2@example.com',
    moduloOrigen: ModuloOrigen.VERIFICACION,
    titulo: 'Resultado de tu verificación',
    mensaje: 'Tu documento fue rechazado: Documento no válido (revisión simulada).',
    tipoReferencia: 'SOLICITUD_VERIFICACION',
    referenciaId: idIngresos('b0000000', 3),
    estado: EstadoNotificacion.NO_LEIDA,
    hace: 24,
  },
  {
    email: 'demo2@example.com',
    moduloOrigen: ModuloOrigen.PAGOS,
    titulo: 'Depósito resuelto',
    mensaje: 'Tu depósito de $25.00 por Mezcladora pequeña fue liberado automáticamente por vencimiento del plazo.',
    tipoReferencia: 'DEPOSITO_RESUELTO',
    referenciaId: idIngresos('a2000000', 5),
    estado: EstadoNotificacion.NO_LEIDA,
    hace: 120,
  },
  {
    email: EMAIL_ARRENDADOR_QA,
    moduloOrigen: ModuloOrigen.PAGOS,
    titulo: 'Pago recibido',
    mensaje: 'Se aprobó el pago de $85.00 de demo por Mezcladora pequeña.',
    tipoReferencia: 'PAGO_APROBADO',
    referenciaId: idIngresos('a1000000', 22),
    estado: EstadoNotificacion.NO_LEIDA,
    hace: 48,
  },
] as const;

// Un aviso leído se marcó como tal poco después de crearse.
const creadaEnMas = (fecha: Date) => new Date(fecha.getTime() + 5 * 60 * 1000);

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

// Las fotos no van en la base: la base guarda la URL (/uploads/bienes/…) y el
// archivo vive en UPLOADS_DIR, la carpeta que la API sirve en /uploads. Para que
// los bienes de la demostración se vean con imagen, el seed escribe ahí una
// imagen de relleno por cada foto. UPLOADS_DIR se resuelve igual que en la API
// (app.setup.ts): relativa al directorio de trabajo.
//
// - En Docker, correr el seed DENTRO del contenedor de la API
//   (`docker compose exec api npx prisma db seed`): así UPLOADS_DIR es
//   /app/uploads, que es el volumen `uploads`. Corrido desde el host, los
//   archivos quedarían en la carpeta del host y no en el volumen.
// - Nunca pisa un archivo que ya exista, para no borrar una foto real.
const DIRECTORIO_UPLOADS = path.resolve(process.env.UPLOADS_DIR ?? 'uploads');
const PREFIJO_UPLOADS = '/uploads/';

async function escribirFotoDeRelleno(url: string): Promise<boolean> {
  if (!url.startsWith(PREFIJO_UPLOADS)) return false;
  const destino = path.resolve(DIRECTORIO_UPLOADS, url.slice(PREFIJO_UPLOADS.length));
  // Una URL con `..` no puede escribir fuera de la carpeta de fotos.
  if (!destino.startsWith(DIRECTORIO_UPLOADS + path.sep)) return false;

  const existe = await access(destino).then(() => true, () => false);
  if (existe) return false;

  // La imagen se elige por la URL para que el mismo bien tenga siempre la misma.
  const indice = [...url].reduce((suma, c) => suma + c.charCodeAt(0), 0) % IMAGENES_DE_RELLENO.length;
  await mkdir(path.dirname(destino), { recursive: true });
  await writeFile(destino, IMAGENES_DE_RELLENO[indice]);
  return true;
}

// Registra la foto en la base y deja su archivo de relleno en UPLOADS_DIR.
async function asegurarFoto(bienId: string, orden: number, url: string): Promise<boolean> {
  const foto = { url, esPrincipal: orden === 1 };
  await prisma.fotoBien.upsert({
    where: { bienId_orden: { bienId, orden } },
    update: foto,
    create: { ...foto, bienId, orden },
  });
  return escribirFotoDeRelleno(url);
}

async function main() {
  let imagenesEscritas = 0;
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);

  // `upsert` hace el seed idempotente: se puede correr las veces que haga falta.
  // El `update` también fija nombre y rol para corregir a un usuario demo que
  // ya existía y recibió valores por defecto en la migración.
  for (const { email, nombreUsuario, rol } of USUARIOS) {
    const usuario = await prisma.usuario.upsert({
      where: { email },
      update: { nombreUsuario, rol },
      create: { email, nombreUsuario, rol, passwordHash },
    });

    console.log(`Usuario listo: ${usuario.email} (${usuario.rol}) / ${DEMO_PASSWORD}`);
  }

  const arrendador = await prisma.usuario.findUniqueOrThrow({
    where: { email: 'arrendador@example.com' },
  });

  for (const { fotos, ...bien } of [...BIENES, ...BIENES_BUSQUEDA]) {
    const datos = { ...bien, arrendadorId: arrendador.id };
    await prisma.bien.upsert({ where: { id: bien.id }, update: datos, create: datos });

    for (const [indice, url] of fotos.entries()) {
      if (await asegurarFoto(bien.id, indice + 1, url)) imagenesEscritas += 1;
    }

    console.log(`Bien listo: ${bien.titulo} (${fotos.length} fotos)`);
  }

  const arrendatario = await prisma.usuario.findUniqueOrThrow({
    where: { email: 'demo@example.com' },
  });

  // El update de la reserva no toca procesadaEn: se fija solo al crearla.
  await prisma.reserva.upsert({
    where: { id: RESERVA_CONFIRMADA.id },
    update: { ...RESERVA_CONFIRMADA, arrendatarioId: arrendatario.id },
    create: {
      ...RESERVA_CONFIRMADA,
      arrendatarioId: arrendatario.id,
      procesadaEn: new Date(),
    },
  });

  await prisma.bloqueoFecha.upsert({
    where: { id: BLOQUEO_FECHA.id },
    update: BLOQUEO_FECHA,
    create: BLOQUEO_FECHA,
  });

  console.log('Reserva confirmada y bloqueo de fechas listos');

  for (const reserva of [RESERVA_CON_RESENA, RESERVA_SIN_RESENA]) {
    const datos = { ...reserva, arrendatarioId: arrendatario.id };
    await prisma.reserva.upsert({
      where: { id: reserva.id },
      update: datos,
      create: { ...datos, procesadaEn: new Date() },
    });
  }

  // El update va vacío porque una reseña no se edita.
  await prisma.resena.upsert({
    where: {
      reservaId_tipo: {
        reservaId: RESENA_BIEN.reservaId,
        tipo: RESENA_BIEN.tipo,
      },
    },
    update: {},
    create: { ...RESENA_BIEN, autorId: arrendatario.id },
  });

  console.log('Reservas finalizadas y reseña listas');

  // Datos de prueba del panel de reportes (DB-23.1).
  const arrendadores = new Map<string, string>();
  for (const email of ['arrendador@example.com', 'arrendador2@example.com']) {
    const { id } = await prisma.usuario.findUniqueOrThrow({ where: { email } });
    arrendadores.set(email, id);
  }

  for (const { email, ...bien } of BIENES_INGRESOS) {
    const datos = { ...bien, arrendadorId: arrendadores.get(email)! };
    await prisma.bien.upsert({ where: { id: bien.id }, update: datos, create: datos });
    if (await asegurarFoto(bien.id, 1, `/uploads/bienes/${bien.id}/1.jpg`)) imagenesEscritas += 1;
  }

  // Al repetir el seed, las fechas de cada reserva se mueven. Si R1 se moviera
  // primero, podría caer sobre las fechas aún sin actualizar de R2 (mismo bien) y
  // reserva_sin_solape fallaría con 23P01. Por eso se mueven primero las que van
  // por delante en la dirección del movimiento:
  // - Normalmente las fechas avanzan (otro día): de la más reciente a la más
  //   antigua, así el rango viejo de R2 queda libre para R1.
  // - Pueden retroceder un día una sola vez, en una base sembrada entre las
  //   18:00 y la medianoche con el seed anterior, que contaba "hoy" en UTC: ahí
  //   va de la más antigua a la más reciente.
  // La dirección se mira en cada bloque, en su primera reserva ya guardada (un
  // seed que falló a medias puede haber movido un bloque y otro no). En una base
  // vacía no hay nada que mover y el orden da igual.
  const enOrdenSeguro = async <T extends { n: number; fin: number }>(
    reservas: readonly T[],
    prefijo = '10000000',
  ): Promise<T[]> => {
    const guardada = await prisma.reserva.findUnique({
      where: { id: idIngresos(prefijo, reservas[0].n) },
      select: { fechaFin: true },
    });
    const retrocede = guardada !== null && guardada.fechaFin > diaHace(reservas[0].fin);
    return retrocede ? [...reservas] : [...reservas].reverse();
  };

  // Devuelve a su punto de partida lo que la demostración (o cualquier uso de la
  // app) generó sobre las reservas y bloqueos del seed, para que repetirlo deje la
  // demostración como nueva:
  // - Las reservas que alguien creó sobre los bienes del seed se eliminan: las
  //   fechas del seed avanzan cada día y, si chocaran con una de ellas, el seed
  //   fallaría con 23P01 (reserva_sin_solape) a medias.
  // - Se borran los pagos, depósitos, devoluciones, reseñas y conversaciones de
  //   las reservas del seed; el seed los vuelve a crear con su definición. Sin
  //   esto una reserva volvía a EN_CURSO pero conservaba su devolución, y ya no
  //   se podía devolver ni resolver su depósito.
  // - Se borran los bloqueos creados sobre esos bienes.
  const idsReservasSeed = [
    ...RESERVAS_INGRESOS.map((r) => idIngresos('10000000', r.n)),
    ...RESERVAS_OCUPACION.map((r) => idIngresos('10000000', r.n)),
    ...RESERVAS_QA.map((r) => idQa(r.n)),
  ];
  const idsBloqueosSeed = [
    ...BLOQUEOS_OCUPACION.map((b) => idIngresos('41000000', b.n)),
    ...BLOQUEOS_QA.map((b) => idIngresos('a4000000', b.n)),
  ];
  const idsBienesSeed = [...BIENES_INGRESOS.map((b) => b.id), ...BIENES_QA.map((b) => b.id)];
  const reservasAjenas = await prisma.reserva.findMany({
    where: { bienId: { in: idsBienesSeed }, id: { notIn: idsReservasSeed } },
    select: { id: true },
  });
  const idsAjenas = reservasAjenas.map((r) => r.id);
  const aReiniciar = [...idsReservasSeed, ...idsAjenas];
  await prisma.$transaction([
    prisma.mensaje.deleteMany({ where: { conversacion: { reservaId: { in: aReiniciar } } } }),
    prisma.conversacion.deleteMany({ where: { reservaId: { in: aReiniciar } } }),
    prisma.resena.deleteMany({ where: { reservaId: { in: aReiniciar } } }),
    prisma.devolucion.deleteMany({ where: { reservaId: { in: aReiniciar } } }),
    prisma.deposito.deleteMany({ where: { reservaId: { in: aReiniciar } } }),
    prisma.pago.deleteMany({ where: { reservaId: { in: aReiniciar } } }),
    prisma.reserva.deleteMany({ where: { id: { in: idsAjenas } } }),
    prisma.bloqueoFecha.deleteMany({
      where: { bienId: { in: idsBienesSeed }, id: { notIn: idsBloqueosSeed } },
    }),
  ]);

  for (const r of await enOrdenSeguro(RESERVAS_INGRESOS)) {
    const finalizada = r.estado === EstadoReserva.FINALIZADA;
    const reserva = {
      bienId: idIngresos('00000000', r.bien),
      arrendatarioId: arrendatario.id,
      fechaInicio: diaHace(r.inicio),
      fechaFin: diaHace(r.fin),
      estado: r.estado,
      finalizadaEn: finalizada ? diaHace(r.fin) : null,
    };
    const reservaId = idIngresos('10000000', r.n);
    await prisma.reserva.upsert({
      where: { id: reservaId },
      update: reserva,
      create: { ...reserva, id: reservaId, procesadaEn: new Date() },
    });

    const exitoso = r.pago.estado === EstadoPago.SIMULADO_EXITOSO;
    const total = (Number(r.pago.alquiler) + Number(r.pago.deposito)).toFixed(2);
    const pago = {
      reservaId,
      modalidad: ModalidadPago.TARJETA,
      importeAlquiler: r.pago.alquiler,
      importeDeposito: r.pago.deposito,
      total,
      estado: r.pago.estado,
      fechaHora: haceDias(r.pago.hace),
      comprobanteId: exitoso ? idIngresos('80000000', r.n) : null,
      ultimosCuatro: exitoso ? '4242' : '0002',
      motivoRechazo: exitoso ? null : 'Tarjeta rechazada por la pasarela simulada.',
    };
    const pagoId = idIngresos('60000000', r.n);
    await prisma.pago.upsert({ where: { id: pagoId }, update: pago, create: { ...pago, id: pagoId } });

    if (r.depositoResuelto) {
      const original = Number(r.pago.deposito);
      const retenido = Number(r.depositoResuelto.retenido);
      const deposito = {
        reservaId,
        resueltoPorId: arrendadores.get('arrendador@example.com')!,
        importeOriginal: r.pago.deposito,
        importeRetenido: r.depositoResuelto.retenido,
        importeLiberado: (original - retenido).toFixed(2),
        estado: r.depositoResuelto.estado,
        justificacion: r.depositoResuelto.justificacion,
        fechaResolucion: haceDias(r.depositoResuelto.hace),
      };
      const depositoId = idIngresos('70000000', r.n);
      await prisma.deposito.upsert({
        where: { id: depositoId },
        update: deposito,
        create: { ...deposito, id: depositoId },
      });
    }
  }

  // Reservas y bloqueos de ocupación (DB-24.1). Mismo cuidado que arriba: si las
  // fechas avanzan y la FINALIZADA del Bien 4 se moviera antes que su EN_CURSO,
  // caería sobre el rango aún sin actualizar de la EN_CURSO (23P01); si
  // retroceden, pasa al revés.
  for (const r of await enOrdenSeguro(RESERVAS_OCUPACION)) {
    const reserva = {
      bienId: idIngresos('00000000', r.bien),
      arrendatarioId: arrendatario.id,
      fechaInicio: diaHace(r.inicio),
      fechaFin: diaHace(r.fin),
      estado: r.estado,
      motivoResolucion: r.estado === EstadoReserva.RECHAZADA ? 'FECHAS_NO_DISPONIBLES' : null,
      finalizadaEn: r.estado === EstadoReserva.FINALIZADA ? diaHace(r.fin) : null,
    };
    const reservaId = idIngresos('10000000', r.n);
    await prisma.reserva.upsert({
      where: { id: reservaId },
      update: reserva,
      create: {
        ...reserva,
        id: reservaId,
        // Una solicitud EN_COLA todavía no fue procesada.
        procesadaEn: r.estado === EstadoReserva.EN_COLA ? null : new Date(),
      },
    });
  }

  for (const b of BLOQUEOS_OCUPACION) {
    const bloqueo = {
      bienId: idIngresos('00000000', b.bien),
      fechaInicio: diaHace(b.inicio),
      fechaFin: diaHace(b.fin),
    };
    const bloqueoId = idIngresos('41000000', b.n);
    await prisma.bloqueoFecha.upsert({
      where: { id: bloqueoId },
      update: bloqueo,
      create: { ...bloqueo, id: bloqueoId },
    });
  }

  console.log(
    `Ocupación lista: ${RESERVAS_OCUPACION.length} reservas y ${BLOQUEOS_OCUPACION.length} bloqueos`,
  );

  // Reseñas del panel (DB-25.1). El update va vacío porque una reseña no se edita;
  // la reserva ya existe porque las reservas se cargan arriba.
  for (const r of RESENAS_PANEL) {
    const { reserva, ...resena } = r;
    await prisma.resena.upsert({
      where: { reservaId_tipo: { reservaId: idIngresos('10000000', reserva), tipo: r.tipo } },
      update: {},
      create: { ...resena, reservaId: idIngresos('10000000', reserva), autorId: arrendatario.id },
    });
  }

  console.log(`Reseñas del panel listas: ${RESENAS_PANEL.length}`);

  console.log(
    `Panel de reportes listo: ${BIENES_INGRESOS.length} bienes, ${RESERVAS_INGRESOS.length} reservas con sus pagos y depósitos`,
  );

  for (const { email, ...aviso } of AVISOS) {
    const { id: destinatarioId } = await prisma.usuario.findUniqueOrThrow({
      where: { email },
    });

    await prisma.notificacion.upsert({
      where: {
        destinatarioId_tipoReferencia_referenciaId: {
          destinatarioId,
          tipoReferencia: aviso.tipoReferencia,
          referenciaId: aviso.referenciaId,
        },
      },
      update: {},
      create: {
        ...aviso,
        destinatarioId,
        leidaEn: aviso.estado === EstadoNotificacion.LEIDA ? new Date() : null,
      },
    });
  }

  console.log(`Avisos listos: ${AVISOS.length}`);

  // Datos de prueba de QA (ver el comentario de DATOS QA arriba).
  const idsUsuario = new Map<string, string>();
  for (const { email } of USUARIOS) {
    const { id } = await prisma.usuario.findUniqueOrThrow({ where: { email } });
    idsUsuario.set(email, id);
  }
  const arrendadorQa = idsUsuario.get(EMAIL_ARRENDADOR_QA)!;

  // Las solicitudes de verificación que los usuarios del seed enviaron desde la
  // app se eliminan (con su documento, por cascada) y con ellas sus avisos. Sin
  // esto, quien se verificó en la demostración (H18) seguía verificado aunque se
  // repitiera el seed.
  const idsSolicitudesSeed = SOLICITUDES_QA.map((s) => idIngresos('b0000000', s.n));
  await prisma.solicitudVerificacion.deleteMany({
    where: { usuarioId: { in: [...idsUsuario.values()] }, id: { notIn: idsSolicitudesSeed } },
  });
  await prisma.notificacion.deleteMany({
    where: {
      destinatarioId: { in: [...idsUsuario.values()] },
      tipoReferencia: 'SOLICITUD_VERIFICACION',
      referenciaId: { notIn: idsSolicitudesSeed },
    },
  });

  for (const s of SOLICITUDES_QA) {
    const solicitud = {
      usuarioId: idsUsuario.get(s.email)!,
      estado: s.estado,
      motivo: s.motivo,
      revisadoEn: haceDias(1),
    };
    const solicitudId = idIngresos('b0000000', s.n);
    await prisma.solicitudVerificacion.upsert({
      where: { id: solicitudId },
      update: solicitud,
      create: { ...solicitud, id: solicitudId, creadaEn: haceDias(2) },
    });

    const contenido = Buffer.from(`Documento de identidad de prueba de ${s.email}.`);
    const documento = {
      solicitudId,
      nombreArchivo: s.nombreArchivo,
      contenido,
      mimeType: 'application/pdf',
      tamanoBytes: contenido.length,
    };
    await prisma.documentoVerificacion.upsert({
      where: { solicitudId },
      update: documento,
      create: { ...documento, id: idIngresos('b1000000', s.n) },
    });
  }

  for (const { soloVerificados, ...bien } of BIENES_QA) {
    const datos = { ...bien, arrendadorId: arrendadorQa };
    await prisma.bien.upsert({ where: { id: bien.id }, update: datos, create: datos });
    await prisma.politicaVerificacionBien.upsert({
      where: { bienId: bien.id },
      update: { soloVerificados },
      create: { bienId: bien.id, soloVerificados },
    });
    if (await asegurarFoto(bien.id, 1, `/uploads/bienes/${bien.id}/1.jpg`)) imagenesEscritas += 1;
  }

  for (const r of await enOrdenSeguro(RESERVAS_QA, 'a0000000')) {
    const finalizada = r.estado === EstadoReserva.FINALIZADA;
    const reserva = {
      bienId: idIngresos('90000000', r.bien),
      arrendatarioId: idsUsuario.get(r.arrendatario)!,
      fechaInicio: diaHace(r.inicio),
      fechaFin: diaHace(r.fin),
      estado: r.estado,
      finalizadaEn: finalizada ? diaHace(r.fin) : null,
      cierreAutomatico: r.cierreAutomatico ?? false,
    };
    const reservaId = idQa(r.n);
    await prisma.reserva.upsert({
      where: { id: reservaId },
      update: reserva,
      create: { ...reserva, id: reservaId, procesadaEn: new Date() },
    });

    if (r.devolucion) {
      const devolucion = {
        reservaId,
        registradoPorId: arrendadorQa,
        fechaDevolucion: diaHace(r.fin),
        estadoFinalBien: EstadoFinalBien.BUEN_ESTADO,
        observaciones: null,
      };
      await prisma.devolucion.upsert({
        where: { reservaId },
        update: devolucion,
        create: { ...devolucion, id: idIngresos('a5000000', r.n) },
      });
    }

    if (r.pago) {
      const exitoso = r.pago.estado === EstadoPago.SIMULADO_EXITOSO;
      const pago = {
        reservaId,
        modalidad: ModalidadPago.TARJETA,
        importeAlquiler: r.pago.alquiler,
        importeDeposito: r.pago.deposito,
        total: (Number(r.pago.alquiler) + Number(r.pago.deposito)).toFixed(2),
        estado: r.pago.estado,
        fechaHora: haceDias(r.pago.hace),
        comprobanteId: exitoso ? idIngresos('a3000000', r.n) : null,
        ultimosCuatro: exitoso ? '4242' : null,
        motivoRechazo: null,
      };
      const pagoId = idIngresos('a1000000', r.n);
      await prisma.pago.upsert({ where: { id: pagoId }, update: pago, create: { ...pago, id: pagoId } });
    }

    if (r.deposito && r.pago) {
      const original = Number(r.pago.deposito);
      const retenido = Number(r.deposito.retenido);
      const resuelto = r.deposito.resueltoHace !== null;
      const deposito = {
        reservaId,
        resueltoPorId: resuelto && !r.deposito.automatica ? arrendadorQa : null,
        importeOriginal: r.pago.deposito,
        importeRetenido: r.deposito.retenido,
        importeLiberado: resuelto ? (original - retenido).toFixed(2) : '0.00',
        estado: r.deposito.estado,
        justificacion: null,
        fechaResolucion: resuelto ? haceDias(r.deposito.resueltoHace!) : null,
        resolucionAutomatica: r.deposito.automatica,
        // Plazo de 3 días contado desde que la reserva quedó FINALIZADA.
        plazoResolucion: finalizada ? new Date(diaHace(r.fin).getTime() + 3 * MS_POR_DIA) : null,
      };
      const depositoId = idIngresos('a2000000', r.n);
      await prisma.deposito.upsert({
        where: { id: depositoId },
        update: deposito,
        create: { ...deposito, id: depositoId },
      });
    }

    if (r.resena) {
      await prisma.resena.upsert({
        where: { reservaId_tipo: { reservaId, tipo: TipoResena.BIEN } },
        update: {},
        create: { ...r.resena, reservaId, tipo: TipoResena.BIEN, autorId: reserva.arrendatarioId },
      });
    }
  }

  for (const b of BLOQUEOS_QA) {
    const bloqueo = {
      bienId: idIngresos('90000000', b.bien),
      fechaInicio: diaHace(b.dia),
      fechaFin: diaHace(b.dia),
    };
    const bloqueoId = idIngresos('a4000000', b.n);
    await prisma.bloqueoFecha.upsert({
      where: { id: bloqueoId },
      update: bloqueo,
      create: { ...bloqueo, id: bloqueoId },
    });
  }

  for (const { email, creadaEn, ...aviso } of AVISOS_QA) {
    const destinatarioId = idsUsuario.get(email)!;
    await prisma.notificacion.upsert({
      where: {
        destinatarioId_tipoReferencia_referenciaId: {
          destinatarioId,
          tipoReferencia: aviso.tipoReferencia,
          referenciaId: aviso.referenciaId,
        },
      },
      update: {},
      create: {
        ...aviso,
        destinatarioId,
        creadaEn,
        leidaEn: aviso.estado === EstadoNotificacion.LEIDA ? creadaEn : null,
      },
    });
  }

  console.log(
    `Datos de QA listos: ${SOLICITUDES_QA.length} verificaciones, ${BIENES_QA.length} bienes, ` +
      `${RESERVAS_QA.length} reservas, ${BLOQUEOS_QA.length} bloqueos y ${AVISOS_QA.length} avisos`,
  );

  // Datos de la demostración (ver el comentario de CONVERSACIONES_DEMO).
  for (const c of CONVERSACIONES_DEMO) {
    const arrendadorId = idsUsuario.get(c.arrendador)!;
    const arrendatarioId = idsUsuario.get(c.arrendatario)!;
    const conversacionId = idIngresos('d0000000', c.n);
    const conversacion = { bienId: c.bienId, reservaId: c.reservaId, arrendadorId, arrendatarioId };
    await prisma.conversacion.upsert({
      where: { id: conversacionId },
      update: conversacion,
      create: { ...conversacion, id: conversacionId },
    });

    // Una consulta previa sigue viva al repetir el seed: se quitan los mensajes
    // que se escribieron después para volver a la conversación original.
    await prisma.mensaje.deleteMany({
      where: {
        conversacionId,
        id: { notIn: c.mensajes.map((_, i) => idIngresos(`d1${String(c.n).padStart(6, '0')}`, i + 1)) },
      },
    });

    for (const [indice, m] of c.mensajes.entries()) {
      const remitenteId = m.de === 'arrendador' ? arrendadorId : arrendatarioId;
      const destinatarioId = m.de === 'arrendador' ? arrendatarioId : arrendadorId;
      const mensajeId = idIngresos(`d1${String(c.n).padStart(6, '0')}`, indice + 1);
      const creadoEn = horasAtras(m.hace);
      // El update va vacío porque un mensaje no se edita.
      await prisma.mensaje.upsert({
        where: { id: mensajeId },
        update: {},
        create: { id: mensajeId, conversacionId, remitenteId, contenido: m.contenido, creadoEn },
      });

      const remitente = m.de === 'arrendador' ? c.arrendador : c.arrendatario;
      const nombre = USUARIOS.find((u) => u.email === remitente)!.nombreUsuario;
      await prisma.notificacion.upsert({
        where: {
          destinatarioId_tipoReferencia_referenciaId: {
            destinatarioId,
            tipoReferencia: 'MENSAJE',
            referenciaId: mensajeId,
          },
        },
        // Repetir el seed vuelve a dejar el aviso leído o sin leer, como estaba.
        update: {
          estado: m.leido ? EstadoNotificacion.LEIDA : EstadoNotificacion.NO_LEIDA,
          leidaEn: m.leido ? creadaEnMas(creadoEn) : null,
        },
        create: {
          destinatarioId,
          moduloOrigen: ModuloOrigen.MENSAJERIA,
          titulo: c.titulo,
          mensaje: `${nombre}: ${m.contenido}`,
          tipoReferencia: 'MENSAJE',
          referenciaId: mensajeId,
          estado: m.leido ? EstadoNotificacion.LEIDA : EstadoNotificacion.NO_LEIDA,
          creadaEn: creadoEn,
          leidaEn: m.leido ? creadaEnMas(creadoEn) : null,
        },
      });
    }
  }

  // El update va vacío porque una reseña no se edita.
  for (const r of RESENAS_DEMO) {
    const reservaId = idQa(r.reserva);
    await prisma.resena.upsert({
      where: { reservaId_tipo: { reservaId, tipo: r.tipo } },
      update: {},
      create: {
        reservaId,
        tipo: r.tipo,
        autorId: idsUsuario.get(r.autor)!,
        puntuacion: r.puntuacion,
        comentario: r.comentario,
      },
    });
  }

  for (const { email, hace, ...aviso } of AVISOS_DEMO) {
    const destinatarioId = idsUsuario.get(email)!;
    const creadaEn = horasAtras(hace);
    await prisma.notificacion.upsert({
      where: {
        destinatarioId_tipoReferencia_referenciaId: {
          destinatarioId,
          tipoReferencia: aviso.tipoReferencia,
          referenciaId: aviso.referenciaId,
        },
      },
      update: {
        estado: aviso.estado,
        leidaEn: aviso.estado === EstadoNotificacion.LEIDA ? creadaEnMas(creadaEn) : null,
      },
      create: {
        ...aviso,
        destinatarioId,
        creadaEn,
        leidaEn: aviso.estado === EstadoNotificacion.LEIDA ? creadaEnMas(creadaEn) : null,
      },
    });
  }

  console.log(
    `Demostración lista: ${CONVERSACIONES_DEMO.length} conversaciones, ` +
      `${RESENAS_DEMO.length} reseñas y ${AVISOS_DEMO.length} avisos adicionales`,
  );

  console.log(`Fotos de relleno: ${imagenesEscritas} escritas en ${DIRECTORIO_UPLOADS}`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
