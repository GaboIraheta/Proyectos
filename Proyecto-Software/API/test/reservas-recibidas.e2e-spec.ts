import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import type { EstadoReserva } from '@PrismaClient';
import { crearApp } from './helpers/crear-app.js';

/**
 * Reservas recibidas en los bienes del arrendador (BE-27.1).
 *
 * Cada escenario usa su propio arrendador, con sufijo único, para que los
 * conteos no dependan de otras pruebas:
 * - `lleno`: 45 reservas, 9 de cada estado filtrable, en tres páginas.
 * - `veinte`: exactamente 20 reservas, una sola página.
 * - `orden`: empates de fecha de inicio y de creación, y una CANCELADA.
 * - `otro`: reservas de otro arrendador, que nunca deben aparecer.
 * - `vacio`: sin bienes ni reservas.
 * - `enriquecido`: reservas con foto principal, pagos, depósito, finalización
 *   y motivo de rechazo, para el formato enriquecido de BE-6.5.
 * - `ajeno`: una reserva con foto y pago que `enriquecido` nunca debe ver.
 *
 * Las reservas se insertan directamente. Las CONFIRMADA, EN_CURSO y
 * FINALIZADA de un mismo bien no pueden compartir días (`reserva_sin_solape`),
 * así que cada una tiene su propio rango.
 */
describe('GET /reservas/recibidas (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';
  const ESTADOS: EstadoReserva[] = [
    'EN_COLA',
    'CONFIRMADA',
    'RECHAZADA',
    'EN_CURSO',
    'FINALIZADA',
  ];

  const usuario = (prefijo: string, rol: 'ARRENDADOR' | 'ARRENDATARIO') => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const datos = {
    lleno: usuario('rec_lleno', 'ARRENDADOR'),
    veinte: usuario('rec_veinte', 'ARRENDADOR'),
    orden: usuario('rec_orden', 'ARRENDADOR'),
    otro: usuario('rec_otro', 'ARRENDADOR'),
    vacio: usuario('rec_vacio', 'ARRENDADOR'),
    enriquecido: usuario('rec_enr', 'ARRENDADOR'),
    ajeno: usuario('rec_ajeno', 'ARRENDADOR'),
    inquilino: usuario('rec_inq', 'ARRENDATARIO'),
  };
  type Clave = keyof typeof datos;
  const emails = Object.values(datos).map((u) => u.email);

  const tokens = {} as Record<Clave, string>;
  const ids = {} as Record<Clave, string>;
  const bienes: string[] = [];
  /** Ids de las reservas de cada arrendador, en el orden esperado. */
  const reservasDe = {} as Record<
    'lleno' | 'veinte' | 'orden' | 'otro',
    string[]
  >;
  /** Estado de cada reserva de `lleno`. */
  const estadoDe = new Map<string, EstadoReserva>();

  const http = () => request(app.getHttpServer());

  const registrarYEntrar = async (clave: Clave) => {
    await http().post('/api/v1/users').send(datos[clave]).expect(201);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ email: datos[clave].email, password })
      .expect(200);
    tokens[clave] = login.body.accessToken as string;
    ids[clave] = login.body.user.id as string;
  };

  const crearBien = async (duenoId: string) => {
    const { id } = await prisma.bien.create({
      data: {
        arrendadorId: duenoId,
        tipo: 'PROPIEDAD',
        categoria: 'Casa',
        titulo: `Recibidas ${sufijo} ${bienes.length}`,
        descripcion: 'Bien de prueba e2e',
        precio: 50,
        unidadCobro: 'NOCHE',
        departamento: 'San Salvador',
        municipio: 'San Salvador',
      },
    });
    bienes.push(id);
    return id;
  };

  const dia = (n: number) =>
    new Date(Date.UTC(2027, 0, 1) + n * 24 * 60 * 60 * 1000);
  const texto = (fecha: Date) => fecha.toISOString().slice(0, 10);

  const crearReserva = async (
    bienId: string,
    inicio: Date,
    estado: EstadoReserva | 'CANCELADA',
    creadaEn: Date,
  ) =>
    (
      await prisma.reserva.create({
        data: {
          bienId,
          arrendatarioId: ids.inquilino,
          fechaInicio: inicio,
          fechaFin: inicio,
          estado,
          creadaEn,
        },
      })
    ).id;

  const recibidas = (token: string | undefined, query = '') => {
    const peticion = http().get(`/api/v1/reservas/recibidas${query}`);
    return token ? peticion.set('Authorization', `Bearer ${token}`) : peticion;
  };

  const idsDe = (body: { items: { id: string }[] }) =>
    body.items.map((item) => item.id);

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    for (const clave of Object.keys(datos) as Clave[]) {
      await registrarYEntrar(clave);
    }
    const creada = new Date('2026-11-01T12:00:00.000Z');

    // lleno: 45 reservas en días distintos, en orden de fecha de inicio.
    const bienLleno = await crearBien(ids.lleno);
    reservasDe.lleno = [];
    for (let i = 0; i < 45; i += 1) {
      const estado = ESTADOS[i % ESTADOS.length]!;
      const id = await crearReserva(bienLleno, dia(i), estado, creada);
      reservasDe.lleno.push(id);
      estadoDe.set(id, estado);
    }

    // veinte: exactamente una página.
    const bienVeinte = await crearBien(ids.veinte);
    reservasDe.veinte = [];
    for (let i = 0; i < 20; i += 1) {
      reservasDe.veinte.push(
        await crearReserva(bienVeinte, dia(i), 'EN_COLA', creada),
      );
    }

    // orden: EN_COLA puede solaparse, así que se fuerzan empates.
    const bienOrden = await crearBien(ids.orden);
    const t = (minutos: number) => new Date(Date.UTC(2026, 10, 1, 12, minutos));
    const primera = await crearReserva(bienOrden, dia(5), 'EN_COLA', t(0));
    const mismaFechaVieja = await crearReserva(
      bienOrden,
      dia(10),
      'EN_COLA',
      t(1),
    );
    const mismaFechaNueva = await crearReserva(
      bienOrden,
      dia(10),
      'EN_COLA',
      t(2),
    );
    const empateA = await crearReserva(bienOrden, dia(15), 'EN_COLA', t(3));
    const empateB = await crearReserva(bienOrden, dia(15), 'EN_COLA', t(3));
    const cancelada = await crearReserva(bienOrden, dia(20), 'CANCELADA', t(4));
    const [menor, mayor] = [empateA, empateB].sort();
    reservasDe.orden = [
      primera,
      mismaFechaNueva,
      mismaFechaVieja,
      menor!,
      mayor!,
      cancelada,
    ];

    // otro: reservas que el resto de los arrendadores nunca deben ver.
    const bienOtro = await crearBien(ids.otro);
    reservasDe.otro = [
      await crearReserva(bienOtro, dia(0), 'CONFIRMADA', creada),
      await crearReserva(bienOtro, dia(1), 'EN_COLA', creada),
      await crearReserva(bienOtro, dia(2), 'CANCELADA', creada),
    ];
  });

  afterAll(async () => {
    if (bienes.length > 0) {
      // Pagos y depósitos impiden borrar su reserva, así que van primero. Las
      // fotos se borran en cascada con el bien.
      const deEstosBienes = { reserva: { bienId: { in: bienes } } };
      await prisma.pago.deleteMany({ where: deEstosBienes });
      await prisma.deposito.deleteMany({ where: deEstosBienes });
      await prisma.reserva.deleteMany({ where: { bienId: { in: bienes } } });
      await prisma.bien.deleteMany({ where: { id: { in: bienes } } });
    }
    await prisma.solicitudVerificacion.deleteMany({
      where: { usuario: { email: { in: emails } } },
    });
    await prisma.notificacion.deleteMany({
      where: { destinatario: { email: { in: emails } } },
    });
    await prisma.usuario.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  describe('paginación', () => {
    it('45 reservas: página 1 con 20, página 2 con 20 y página 3 con 5', async () => {
      const p1 = await recibidas(tokens.lleno, '?pagina=1').expect(200);
      const p2 = await recibidas(tokens.lleno, '?pagina=2').expect(200);
      const p3 = await recibidas(tokens.lleno, '?pagina=3').expect(200);

      expect(p1.body).toMatchObject({ pagina: 1, total: 45, hayMas: true });
      expect(p2.body).toMatchObject({ pagina: 2, total: 45, hayMas: true });
      expect(p3.body).toMatchObject({ pagina: 3, total: 45, hayMas: false });
      expect(p1.body.items).toHaveLength(20);
      expect(p2.body.items).toHaveLength(20);
      expect(p3.body.items).toHaveLength(5);
      // Las tres páginas juntas: todas, sin repetidas y en orden.
      expect([...idsDe(p1.body), ...idsDe(p2.body), ...idsDe(p3.body)]).toEqual(
        reservasDe.lleno,
      );
    });

    it('sin página responde la página 1', async () => {
      const res = await recibidas(tokens.lleno).expect(200);

      expect(res.body.pagina).toBe(1);
      expect(idsDe(res.body)).toEqual(reservasDe.lleno.slice(0, 20));
    });

    it('exactamente 20 reservas: una página completa y hayMas en false', async () => {
      const p1 = await recibidas(tokens.veinte).expect(200);
      const p2 = await recibidas(tokens.veinte, '?pagina=2').expect(200);

      expect(p1.body).toMatchObject({ pagina: 1, total: 20, hayMas: false });
      expect(idsDe(p1.body)).toEqual(reservasDe.veinte);
      expect(p2.body).toEqual({
        items: [],
        pagina: 2,
        total: 20,
        hayMas: false,
      });
    });

    it('una página posterior a la última: 200, sin elementos, con la página pedida y el total real', async () => {
      const res = await recibidas(tokens.lleno, '?pagina=4').expect(200);

      expect(res.body).toEqual({
        items: [],
        pagina: 4,
        total: 45,
        hayMas: false,
      });
    });

    it.each(['1000000', '9007199254740991'])(
      'una página enorme pero exacta (%s) responde 200 sin elementos, nunca 500',
      async (pagina) => {
        const res = await recibidas(tokens.lleno, `?pagina=${pagina}`).expect(
          200,
        );

        expect(res.body).toEqual({
          items: [],
          pagina: Number(pagina),
          total: 45,
          hayMas: false,
        });
      },
    );

    it.each(['9007199254740992', '9007199254740993', '99999999999999999999'])(
      'una página mayor que Number.MAX_SAFE_INTEGER (%s) responde 400, sin perder precisión',
      async (pagina) => {
        await recibidas(tokens.lleno, `?pagina=${pagina}`).expect(400);
      },
    );
  });

  describe('filtro de estado', () => {
    it.each(['EN_COLA', 'CONFIRMADA', 'RECHAZADA', 'EN_CURSO', 'FINALIZADA'])(
      'con estado=%s devuelve solo las 9 reservas de ese estado',
      async (estado) => {
        const res = await recibidas(tokens.lleno, `?estado=${estado}`).expect(
          200,
        );

        const esperadas = reservasDe.lleno.filter(
          (id) => estadoDe.get(id) === estado,
        );
        expect(res.body).toMatchObject({ pagina: 1, total: 9, hayMas: false });
        expect(idsDe(res.body)).toEqual(esperadas);
        for (const item of res.body.items as { estado: string }[]) {
          expect(item.estado).toBe(estado);
        }
      },
    );

    it('estado vacío equivale a no filtrar', async () => {
      const vacio = await recibidas(tokens.lleno, '?estado=&pagina=1').expect(
        200,
      );
      const sinFiltro = await recibidas(tokens.lleno).expect(200);

      expect(vacio.body).toEqual(sinFiltro.body);
      expect(vacio.body.total).toBe(45);
    });

    it('sin filtro incluye las CANCELADA', async () => {
      const res = await recibidas(tokens.orden).expect(200);

      expect(res.body.total).toBe(6);
      expect(idsDe(res.body)).toContain(reservasDe.orden[5]);
    });

    it.each(['CANCELADA', 'en_cola', 'PENDIENTE'])(
      'estado=%s responde 400',
      async (estado) => {
        await recibidas(tokens.lleno, `?estado=${estado}`).expect(400);
      },
    );
  });

  it('ordena por fecha de inicio, luego de la más reciente a la más antigua y, ante empate, por id', async () => {
    const res = await recibidas(tokens.orden).expect(200);

    expect(idsDe(res.body)).toEqual(reservasDe.orden);
  });

  describe('validación', () => {
    it.each(['0', '-1', '1.5', 'abc', ''])(
      'pagina=%s responde 400',
      async (pagina) => {
        await recibidas(tokens.lleno, `?pagina=${pagina}`).expect(400);
      },
    );

    // Solo dígitos decimales, sin ceros a la izquierda: otras formas de
    // escribir un número no se interpretan.
    it.each(['1e2', '0x10', '%202', '1.0', '%2B1', '01'])(
      'pagina=%s (otra forma de escribir un número) responde 400',
      async (pagina) => {
        await recibidas(tokens.lleno, `?pagina=${pagina}`).expect(400);
      },
    );

    it('una página repetida en la query responde 400', async () => {
      await recibidas(tokens.lleno, '?pagina=1&pagina=2').expect(400);
    });

    it('un parámetro desconocido, como arrendadorId, responde 400', async () => {
      await recibidas(tokens.lleno, `?arrendadorId=${ids.otro}`).expect(400);
    });

    // El parser de la query de Express descarta los nombres de propiedades
    // de Object.prototype antes de la validación: no llegan al DTO.
    it.each(['__proto__', 'constructor'])(
      'el parámetro especial %s se descarta: 200, igual que sin él',
      async (nombre) => {
        const sinEl = await recibidas(tokens.lleno).expect(200);
        const conEl = await recibidas(tokens.lleno, `?${nombre}=x`).expect(200);

        expect(conEl.body).toEqual(sinEl.body);
      },
    );
  });

  describe('pertenencia', () => {
    it('cada arrendador ve solo las reservas de sus bienes', async () => {
      const otro = await recibidas(tokens.otro).expect(200);
      expect(otro.body).toMatchObject({ total: 3, hayMas: false });
      expect(new Set(idsDe(otro.body))).toEqual(new Set(reservasDe.otro));

      const ajenas = new Set(reservasDe.otro);
      for (let pagina = 1; pagina <= 3; pagina += 1) {
        const res = await recibidas(tokens.lleno, `?pagina=${pagina}`).expect(
          200,
        );
        for (const id of idsDe(res.body)) expect(ajenas.has(id)).toBe(false);
      }
    });

    it('un arrendador sin reservas recibe una lista vacía', async () => {
      const res = await recibidas(tokens.vacio).expect(200);

      expect(res.body).toEqual({
        items: [],
        pagina: 1,
        total: 0,
        hayMas: false,
      });
    });

    it('cada elemento tiene el formato de las demás consultas de reservas', async () => {
      const res = await recibidas(tokens.otro, '?estado=CONFIRMADA').expect(
        200,
      );

      expect(res.body.items).toEqual([
        expect.objectContaining({
          id: reservasDe.otro[0],
          bienId: expect.any(String),
          arrendatarioId: ids.inquilino,
          fechaInicio: texto(dia(0)),
          fechaFin: texto(dia(0)),
          estado: 'CONFIRMADA',
          motivoResolucion: null,
        }),
      ]);
    });
  });

  describe('autorización y rutas', () => {
    it('sin sesión responde 401', async () => {
      await recibidas(undefined).expect(401);
    });

    it('un ARRENDATARIO recibe 403 (la ruta no se confunde con GET /reservas/:id)', async () => {
      await recibidas(tokens.inquilino).expect(403);
    });

    it('GET /reservas/:id sigue funcionando para el arrendatario', async () => {
      await http()
        .get(`/api/v1/reservas/${reservasDe.otro[0]}`)
        .set('Authorization', `Bearer ${tokens.inquilino}`)
        .expect(200);
    });

    it('POST /reservas sigue siendo solo para ARRENDATARIO', async () => {
      await http()
        .post('/api/v1/reservas')
        .set('Authorization', `Bearer ${tokens.lleno}`)
        .send({
          bienId: bienes[0],
          fechaInicio: '2027-06-10',
          fechaFin: '2027-06-12',
        })
        .expect(403);
    });

    it('GET /reservas/mias sigue siendo solo para ARRENDATARIO', async () => {
      await http()
        .get('/api/v1/reservas/mias')
        .set('Authorization', `Bearer ${tokens.lleno}`)
        .expect(403);
      await http()
        .get('/api/v1/reservas/mias')
        .set('Authorization', `Bearer ${tokens.inquilino}`)
        .expect(200);
    });
  });

  describe('formato enriquecido de BE-6.5', () => {
    const FOTO_PRINCIPAL = `/uploads/bienes/rec-enr-${sufijo}/principal.jpg`;
    const FOTO_AJENA = `/uploads/bienes/rec-ajeno-${sufijo}/principal.jpg`;
    const FINALIZADA_EN = '2027-04-12T18:30:00.000Z';
    const creada = new Date('2026-11-01T12:00:00.000Z');

    let bienConFoto = '';
    let bienSinFoto = '';
    /** FINALIZADA, con pago exitoso y depósito. */
    let finalizada = '';
    let pagoFinalizada = '';
    /** Pago exitoso y, después, un intento rechazado. */
    let exitosoYRechazo = '';
    let pagoExitoso = '';
    /** Solo intentos sin éxito: el más reciente queda PENDIENTE. */
    let sinExito = '';
    let pagoMasReciente = '';
    /** RECHAZADA, sin foto, pagos ni depósito. */
    let rechazada = '';
    /** CONFIRMADA, sin foto, pagos ni depósito. */
    let sinNada = '';
    /** Datos de `ajeno`, que no deben aparecer en la lista de `enriquecido`. */
    let reservaAjena = '';
    let pagoAjeno = '';
    let tituloAjeno = '';

    const crearPago = async (
      reserva: string,
      estado: 'SIMULADO_EXITOSO' | 'SIMULADO_RECHAZADO' | 'PENDIENTE',
      fechaHora: string,
      total: number,
    ) =>
      (
        await prisma.pago.create({
          data: {
            reservaId: reserva,
            modalidad: 'TARJETA',
            importeAlquiler: total,
            importeDeposito: 0,
            total,
            estado,
            fechaHora: new Date(fechaHora),
          },
        })
      ).id;

    /** Bien de equipo con dos fotos: la principal no es la primera por orden. */
    const crearBienConFoto = async (duenoId: string, url: string) => {
      const { id, titulo } = await prisma.bien.create({
        data: {
          arrendadorId: duenoId,
          tipo: 'EQUIPO',
          categoria: 'Herramientas',
          titulo: `Taladro ${sufijo} ${bienes.length}`,
          descripcion: 'Bien de prueba e2e con fotos',
          precio: 75.5,
          unidadCobro: 'DIA',
          departamento: 'San Salvador',
          municipio: 'San Salvador',
          fotos: {
            create: [
              { url: `${url}.otra.jpg`, orden: 0 },
              { url, orden: 1, esPrincipal: true },
            ],
          },
        },
      });
      bienes.push(id);
      return { id, titulo };
    };

    const elemento = (body: { items: { id: string }[] }, id: string) =>
      body.items.find((item) => item.id === id) as Record<string, unknown>;

    beforeAll(async () => {
      bienConFoto = (await crearBienConFoto(ids.enriquecido, FOTO_PRINCIPAL))
        .id;
      bienSinFoto = await crearBien(ids.enriquecido);

      // Cada reserva en días distintos (reserva_sin_solape) y a lo sumo un
      // pago SIMULADO_EXITOSO por reserva (Pagos_un_exitoso_por_reserva_key).
      finalizada = await crearReserva(
        bienConFoto,
        dia(100),
        'FINALIZADA',
        creada,
      );
      await prisma.reserva.update({
        where: { id: finalizada },
        data: { finalizadaEn: new Date(FINALIZADA_EN) },
      });
      pagoFinalizada = await crearPago(
        finalizada,
        'SIMULADO_EXITOSO',
        '2027-03-01T10:00:00.000Z',
        150.75,
      );
      await prisma.deposito.create({
        data: {
          reservaId: finalizada,
          importeOriginal: 50.25,
          importeLiberado: 50.25,
          estado: 'LIBERADO',
        },
      });

      exitosoYRechazo = await crearReserva(
        bienConFoto,
        dia(102),
        'CONFIRMADA',
        creada,
      );
      pagoExitoso = await crearPago(
        exitosoYRechazo,
        'SIMULADO_EXITOSO',
        '2027-03-10T10:00:00.000Z',
        151,
      );
      await crearPago(
        exitosoYRechazo,
        'SIMULADO_RECHAZADO',
        '2027-03-11T10:00:00.000Z',
        151,
      );

      sinExito = await crearReserva(bienConFoto, dia(104), 'EN_COLA', creada);
      await crearPago(
        sinExito,
        'SIMULADO_RECHAZADO',
        '2027-03-20T10:00:00.000Z',
        151,
      );
      pagoMasReciente = await crearPago(
        sinExito,
        'PENDIENTE',
        '2027-03-21T10:00:00.000Z',
        151,
      );

      rechazada = await crearReserva(
        bienSinFoto,
        dia(106),
        'RECHAZADA',
        creada,
      );
      await prisma.reserva.update({
        where: { id: rechazada },
        data: { motivoResolucion: 'FECHAS_NO_DISPONIBLES' },
      });
      sinNada = await crearReserva(bienSinFoto, dia(108), 'CONFIRMADA', creada);

      const bienAjeno = await crearBienConFoto(ids.ajeno, FOTO_AJENA);
      tituloAjeno = bienAjeno.titulo;
      reservaAjena = await crearReserva(
        bienAjeno.id,
        dia(100),
        'CONFIRMADA',
        creada,
      );
      pagoAjeno = await crearPago(
        reservaAjena,
        'SIMULADO_EXITOSO',
        '2027-03-01T10:00:00.000Z',
        99,
      );
    });

    it('lista sus 5 reservas en orden, con el mismo total y paginación', async () => {
      const res = await recibidas(tokens.enriquecido).expect(200);

      expect(res.body).toMatchObject({ pagina: 1, total: 5, hayMas: false });
      expect(idsDe(res.body)).toEqual([
        finalizada,
        exitosoYRechazo,
        sinExito,
        rechazada,
        sinNada,
      ]);
    });

    it('cada elemento trae el bien, el arrendatario y el arrendador (el usuario que consulta)', async () => {
      const res = await recibidas(tokens.enriquecido).expect(200);

      for (const item of res.body.items as Record<string, unknown>[]) {
        expect(item).toMatchObject({
          arrendatario: {
            id: ids.inquilino,
            nombreUsuario: datos.inquilino.nombreUsuario,
          },
          arrendador: {
            id: ids.enriquecido,
            nombreUsuario: datos.enriquecido.nombreUsuario,
          },
        });
      }
      expect(elemento(res.body, finalizada).bien).toEqual({
        id: bienConFoto,
        titulo: expect.stringContaining('Taladro'),
        fotoPrincipalUrl: FOTO_PRINCIPAL,
        precio: 75.5,
        unidadCobro: 'DIA',
      });
      expect(elemento(res.body, sinNada).bien).toEqual({
        id: bienSinFoto,
        titulo: expect.stringContaining('Recibidas'),
        fotoPrincipalUrl: null,
        precio: 50,
        unidadCobro: 'NOCHE',
      });
    });

    it('pago: el exitoso aunque haya un rechazo posterior, si no el más reciente, y null sin pagos', async () => {
      const res = await recibidas(tokens.enriquecido).expect(200);

      expect(elemento(res.body, finalizada).pago).toEqual({
        id: pagoFinalizada,
        estado: 'SIMULADO_EXITOSO',
        total: 150.75,
      });
      expect(elemento(res.body, exitosoYRechazo).pago).toEqual({
        id: pagoExitoso,
        estado: 'SIMULADO_EXITOSO',
        total: 151,
      });
      expect(elemento(res.body, sinExito).pago).toEqual({
        id: pagoMasReciente,
        estado: 'PENDIENTE',
        total: 151,
      });
      expect(elemento(res.body, rechazada).pago).toBeNull();
      expect(elemento(res.body, sinNada).pago).toBeNull();
    });

    it('depósito con estado e importe original, o null; importes como número', async () => {
      const res = await recibidas(tokens.enriquecido).expect(200);
      const conDeposito = elemento(res.body, finalizada) as {
        bien: { precio: unknown };
        pago: { total: unknown };
        deposito: { importeOriginal: unknown };
      };

      expect(conDeposito.deposito).toEqual({
        estado: 'LIBERADO',
        importeOriginal: 50.25,
      });
      for (const id of [exitosoYRechazo, sinExito, rechazada, sinNada]) {
        expect(elemento(res.body, id).deposito).toBeNull();
      }
      expect(typeof conDeposito.bien.precio).toBe('number');
      expect(typeof conDeposito.pago.total).toBe('number');
      expect(typeof conDeposito.deposito.importeOriginal).toBe('number');
    });

    it('finalizadaEn solo en la FINALIZADA y motivoResolucion solo en la RECHAZADA', async () => {
      const res = await recibidas(tokens.enriquecido).expect(200);

      expect(elemento(res.body, finalizada)).toMatchObject({
        estado: 'FINALIZADA',
        finalizadaEn: FINALIZADA_EN,
        motivoResolucion: null,
      });
      expect(elemento(res.body, rechazada)).toMatchObject({
        estado: 'RECHAZADA',
        finalizadaEn: null,
        motivoResolucion: 'FECHAS_NO_DISPONIBLES',
      });
      for (const id of [exitosoYRechazo, sinExito, sinNada]) {
        expect(elemento(res.body, id)).toMatchObject({
          finalizadaEn: null,
          motivoResolucion: null,
        });
      }
    });

    it('con filtro de estado conserva el formato enriquecido', async () => {
      const res = await recibidas(
        tokens.enriquecido,
        '?estado=FINALIZADA',
      ).expect(200);

      expect(res.body).toMatchObject({ pagina: 1, total: 1, hayMas: false });
      expect(res.body.items[0]).toMatchObject({
        id: finalizada,
        bien: { fotoPrincipalUrl: FOTO_PRINCIPAL },
        pago: { id: pagoFinalizada },
        deposito: { estado: 'LIBERADO' },
      });
    });

    it('no muestra reservas, nombres, fotos ni pagos de otro arrendador', async () => {
      const propia = await recibidas(tokens.enriquecido).expect(200);
      const cuerpo = JSON.stringify(propia.body);

      expect(idsDe(propia.body)).not.toContain(reservaAjena);
      for (const dato of [
        reservaAjena,
        pagoAjeno,
        tituloAjeno,
        FOTO_AJENA,
        datos.ajeno.nombreUsuario,
      ]) {
        expect(cuerpo).not.toContain(dato);
      }

      // Y el dueño sí ve su reserva, con sus datos: no es que falten.
      const delAjeno = await recibidas(tokens.ajeno).expect(200);
      expect(delAjeno.body.items).toEqual([
        expect.objectContaining({
          id: reservaAjena,
          bien: expect.objectContaining({ fotoPrincipalUrl: FOTO_AJENA }),
          pago: expect.objectContaining({ id: pagoAjeno }),
        }),
      ]);
    });

    it('un ARRENDATARIO recibe 403 sin ningún dato enriquecido', async () => {
      const res = await recibidas(tokens.inquilino).expect(403);
      const cuerpo = JSON.stringify(res.body);

      expect(res.body).not.toHaveProperty('items');
      for (const dato of [
        finalizada,
        pagoFinalizada,
        FOTO_PRINCIPAL,
        datos.enriquecido.nombreUsuario,
      ]) {
        expect(cuerpo).not.toContain(dato);
      }
    });
  });
});
