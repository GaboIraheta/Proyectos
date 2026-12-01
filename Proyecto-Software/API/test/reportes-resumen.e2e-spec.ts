import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { crearApp } from './helpers/crear-app.js';
import { PrismaService } from '@Prisma/services';

/**
 * Resumen comparativo (H26) contra la base real (DATABASE_URL).
 *
 * Crea sus propios usuarios y bienes, con fechas relativas a hoy en El
 * Salvador, para que los números sean exactos en cualquier base. Con
 * ULTIMO_MES el arrendador A tiene:
 *
 *   Mesa de sonido      60.00   100.0   3.0 (1 reseña)
 *   Proyector 4K         0.00     0.0   sin calificaciones
 *   Salón de eventos   250.00    33.3   4.5 (2 reseñas; la de tipo ARRENDADOR no cuenta)
 *   Taladro industrial   0.00    null   sin calificaciones (todo el mes bloqueado)
 *
 * El Taladro tiene además una reserva vieja que solo entra en el último año.
 * El arrendador B tiene un bien que A nunca debe ver, A tiene un bien INACTIVA
 * que no aparece, y el arrendador C no tiene bienes. Todo se borra al final.
 */
describe('GET /reportes/resumen (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';

  const usuario = (prefijo: string, rol: 'ARRENDADOR' | 'ARRENDATARIO') => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const arrendadorA = usuario('res_a', 'ARRENDADOR');
  const arrendadorB = usuario('res_b', 'ARRENDADOR');
  const arrendadorC = usuario('res_c', 'ARRENDADOR');
  const arrendatario = usuario('res_inq', 'ARRENDATARIO');

  const sesion = {
    A: { token: '', id: '' },
    B: { token: '', id: '' },
    C: { token: '', id: '' },
    inquilino: { token: '', id: '' },
  };

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  /** Instante de hace `n` días. */
  const haceDias = (n: number) => new Date(Date.now() - n * MS_POR_DIA);
  const texto = (fecha: Date) => fecha.toISOString().slice(0, 10);
  const hoy = () =>
    new Date(
      `${new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/El_Salvador',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date())}T00:00:00.000Z`,
    );
  /** Día calendario de hoy menos `n`, a medianoche UTC (columnas DATE). */
  const diaHace = (n: number) => new Date(hoy().getTime() - n * MS_POR_DIA);

  const bienes = {
    salon: '',
    taladro: '',
    proyector: '',
    mesa: '',
    inactivo: '',
    camara: '',
  };

  const crearBien = async (
    duenoId: string,
    titulo: string,
    estado: 'ACTIVA' | 'INACTIVA' = 'ACTIVA',
  ) =>
    (
      await prisma.bien.create({
        data: {
          arrendadorId: duenoId,
          tipo: 'EQUIPO',
          categoria: 'Pruebas',
          titulo: `${titulo} ${sufijo}`,
          descripcion: 'Bien de prueba e2e',
          precio: 10,
          unidadCobro: 'DIA',
          departamento: 'San Salvador',
          municipio: 'San Salvador',
          estado,
        },
      })
    ).id;

  /** Reserva de `inicio` a `fin` días atrás, ambos incluidos. */
  const crearReserva = async (
    bienId: string,
    estado: 'FINALIZADA' | 'CONFIRMADA',
    inicio: number,
    fin: number,
  ) =>
    (
      await prisma.reserva.create({
        data: {
          bienId,
          arrendatarioId: sesion.inquilino.id,
          fechaInicio: diaHace(inicio),
          fechaFin: diaHace(fin),
          estado,
          finalizadaEn: estado === 'FINALIZADA' ? diaHace(fin) : null,
        },
      })
    ).id;

  const crearPago = (reservaId: string, alquiler: string, fechaHora: Date) =>
    prisma.pago.create({
      data: {
        reservaId,
        modalidad: 'TARJETA',
        importeAlquiler: alquiler,
        importeDeposito: '0.00',
        total: alquiler,
        estado: 'SIMULADO_EXITOSO',
        fechaHora,
        comprobanteId: randomUUID(),
        ultimosCuatro: '4242',
      },
    });

  const crearResena = (
    reservaId: string,
    tipo: 'BIEN' | 'ARRENDADOR',
    puntuacion: number,
  ) =>
    prisma.resena.create({
      data: { reservaId, autorId: sesion.inquilino.id, tipo, puntuacion },
    });

  const get = (ruta: string, query = '', token = sesion.A.token) =>
    request(app.getHttpServer())
      .get(`/api/v1/reportes/${ruta}${query}`)
      .set('Authorization', `Bearer ${token}`);
  const consultar = (query = '', token = sesion.A.token) =>
    get('resumen', query, token);

  const registrarYEntrar = async (datos: ReturnType<typeof usuario>) => {
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .send(datos)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    sesion.A = await registrarYEntrar(arrendadorA);
    sesion.B = await registrarYEntrar(arrendadorB);
    sesion.C = await registrarYEntrar(arrendadorC);
    sesion.inquilino = await registrarYEntrar(arrendatario);

    bienes.salon = await crearBien(sesion.A.id, 'Salón de eventos');
    bienes.taladro = await crearBien(sesion.A.id, 'Taladro industrial');
    bienes.proyector = await crearBien(sesion.A.id, 'Proyector 4K');
    bienes.mesa = await crearBien(sesion.A.id, 'Mesa de sonido');
    bienes.inactivo = await crearBien(sesion.A.id, 'Carpa vieja', 'INACTIVA');
    bienes.camara = await crearBien(sesion.B.id, 'Cámara 360');

    // Salón: dos rentas de 5 días en el mes (10 de 30 días, 33.3 %), 250.00 de
    // alquiler y reseñas del bien de 5 y 4. La reseña de 1 al arrendador no
    // entra en el promedio.
    const r1 = await crearReserva(bienes.salon, 'FINALIZADA', 29, 25);
    await crearPago(r1, '100.00', haceDias(28));
    await crearResena(r1, 'BIEN', 5);
    await crearResena(r1, 'ARRENDADOR', 1);
    const r2 = await crearReserva(bienes.salon, 'FINALIZADA', 19, 15);
    await crearPago(r2, '150.00', haceDias(18));
    await crearResena(r2, 'BIEN', 4);

    // Taladro: todo el mes bloqueado (sin días disponibles) y una renta de
    // hace 100 días con pago de 80.00 y reseña de 5, que solo entran en el año.
    await prisma.bloqueoFecha.create({
      data: {
        bienId: bienes.taladro,
        fechaInicio: diaHace(29),
        fechaFin: diaHace(0),
      },
    });
    const r3 = await crearReserva(bienes.taladro, 'FINALIZADA', 104, 100);
    await crearPago(r3, '80.00', haceDias(103));
    await crearResena(r3, 'BIEN', 5);

    // Mesa de sonido: rentada los 30 días del mes, pago de 60.00 y reseña de 3.
    const r4 = await crearReserva(bienes.mesa, 'FINALIZADA', 29, 0);
    await crearPago(r4, '60.00', haceDias(10));
    await crearResena(r4, 'BIEN', 3);

    // Bien INACTIVA de A con movimientos: no debe aparecer.
    const r5 = await crearReserva(bienes.inactivo, 'FINALIZADA', 9, 5);
    await crearPago(r5, '999.00', haceDias(8));

    // Cámara del arrendador B: 500.00 que A nunca debe ver.
    const r6 = await crearReserva(bienes.camara, 'CONFIRMADA', 9, 0);
    await crearPago(r6, '500.00', haceDias(5));
  });

  afterAll(async () => {
    // Si beforeAll falló antes de crear algo, los ids siguen vacíos: filtrarlos
    // evita un segundo error que taparía el original.
    const ids = Object.values(bienes).filter(Boolean);
    if (ids.length > 0) {
      const deLasReservas = { reserva: { bienId: { in: ids } } };
      await prisma.resena.deleteMany({ where: deLasReservas });
      await prisma.pago.deleteMany({ where: deLasReservas });
      await prisma.reserva.deleteMany({ where: { bienId: { in: ids } } });
      await prisma.bloqueoFecha.deleteMany({ where: { bienId: { in: ids } } });
      await prisma.bien.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.usuario.deleteMany({
      where: {
        email: {
          in: [
            arrendadorA.email,
            arrendadorB.email,
            arrendadorC.email,
            arrendatario.email,
          ],
        },
      },
    });
    await app.close();
  });

  const sinSufijo = (titulo: string) => titulo.replace(` ${sufijo}`, '');

  describe('acceso', () => {
    it('un arrendatario recibe 403', async () => {
      await consultar('', sesion.inquilino.token).expect(403);
    });

    it('sin token recibe 401', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/reportes/resumen')
        .expect(401);
    });

    it('rechaza un arrendadorId en la query: el arrendador sale del token', async () => {
      await consultar(`?arrendadorId=${sesion.B.id}`).expect(400);
    });
  });

  describe('periodo', () => {
    it.each([
      ['?periodo=RANGO&desde=2026-01-01', 'Completa las fechas del rango.'],
      [
        '?periodo=RANGO&desde=01/01/2026&hasta=2026-01-31',
        'Usa el formato AAAA-MM-DD.',
      ],
      [
        '?periodo=RANGO&desde=2026-02-10&hasta=2026-02-01',
        'La fecha final no puede ser anterior a la inicial.',
      ],
      [
        '?periodo=RANGO&desde=2026-01-01&hasta=2027-01-01',
        'El rango no puede ser mayor a 365 días.',
      ],
    ])('%s responde 400 con "%s"', async (query, mensaje) => {
      const res = await consultar(query).expect(400);
      expect(res.body.message).toBe(mensaje);
    });

    it('un rango de 365 días se acepta y uno de 366 recibe 400', async () => {
      const res = await consultar(
        '?periodo=RANGO&desde=2026-01-01&hasta=2026-12-31',
      ).expect(200);
      expect(res.body.periodo).toEqual({
        desde: '2026-01-01',
        hasta: '2026-12-31',
      });

      await consultar(
        '?periodo=RANGO&desde=2026-01-01&hasta=2027-01-01',
      ).expect(400);
    });

    it('sin periodo usa el último mes', async () => {
      const res = await consultar().expect(200);
      expect(res.body.periodo).toEqual({
        desde: texto(diaHace(29)),
        hasta: texto(hoy()),
      });
    });
  });

  describe('con los datos de prueba', () => {
    it('ULTIMO_MES: una fila por bien ACTIVA, por título, con las tres métricas', async () => {
      const res = await consultar('?periodo=ULTIMO_MES').expect(200);

      expect(res.body).toMatchObject({
        periodo: { desde: texto(diaHace(29)), hasta: texto(hoy()) },
        moneda: 'USD',
        escalaMaxima: 5,
        totalBienes: 4,
      });
      expect(
        res.body.bienes.map((fila: { titulo: string; bienId: string }) => ({
          ...fila,
          titulo: sinSufijo(fila.titulo),
        })),
      ).toEqual([
        {
          bienId: bienes.mesa,
          titulo: 'Mesa de sonido',
          ingresos: 60,
          tasaOcupacion: 100,
          calificacionPromedio: 3,
          totalResenas: 1,
        },
        {
          bienId: bienes.proyector,
          titulo: 'Proyector 4K',
          ingresos: 0,
          tasaOcupacion: 0,
          calificacionPromedio: null,
          totalResenas: 0,
        },
        {
          bienId: bienes.salon,
          titulo: 'Salón de eventos',
          ingresos: 250,
          tasaOcupacion: 33.3,
          calificacionPromedio: 4.5,
          totalResenas: 2,
        },
        {
          bienId: bienes.taladro,
          titulo: 'Taladro industrial',
          ingresos: 0,
          tasaOcupacion: null,
          calificacionPromedio: null,
          totalResenas: 0,
        },
      ]);
    });

    it('ULTIMO_ANIO: el Taladro suma la renta vieja con su pago y su reseña', async () => {
      const res = await consultar('?periodo=ULTIMO_ANIO').expect(200);
      const taladro = res.body.bienes.find(
        (fila: { bienId: string }) => fila.bienId === bienes.taladro,
      );

      // 365 días menos 30 bloqueados = 335 disponibles; 5 ocupados = 1.5 %.
      expect(taladro).toMatchObject({
        ingresos: 80,
        tasaOcupacion: 1.5,
        calificacionPromedio: 5,
        totalResenas: 1,
      });
    });

    it('no incluye bienes INACTIVA ni de otro arrendador', async () => {
      const delA = await consultar('?periodo=ULTIMO_ANIO').expect(200);
      const idsDeA = delA.body.bienes.map(
        (fila: { bienId: string }) => fila.bienId,
      );
      expect(idsDeA).not.toContain(bienes.inactivo);
      expect(idsDeA).not.toContain(bienes.camara);

      const delB = await consultar(
        '?periodo=ULTIMO_MES',
        sesion.B.token,
      ).expect(200);
      expect(delB.body.bienes).toEqual([
        {
          bienId: bienes.camara,
          titulo: `Cámara 360 ${sufijo}`,
          ingresos: 500,
          tasaOcupacion: 33.3,
          calificacionPromedio: null,
          totalResenas: 0,
        },
      ]);
    });

    it('un arrendador sin bienes recibe una lista vacía', async () => {
      const res = await consultar('', sesion.C.token).expect(200);
      expect(res.body).toMatchObject({ totalBienes: 0, bienes: [] });
    });
  });

  describe('coincide con los reportes individuales', () => {
    type Fila = { bienId: string; [campo: string]: unknown };
    const porBien = (filas: Fila[]) =>
      new Map(filas.map((fila) => [fila.bienId, fila]));

    it.each([
      ['ULTIMO_MES', '?periodo=ULTIMO_MES'],
      ['ULTIMOS_3_MESES', '?periodo=ULTIMOS_3_MESES'],
      ['ULTIMO_ANIO', '?periodo=ULTIMO_ANIO'],
      [
        'RANGO',
        `?periodo=RANGO&desde=${texto(diaHace(120))}&hasta=${texto(diaHace(20))}`,
      ],
    ])(
      '%s: ingresos, ocupación y calificación son los de cada endpoint',
      async (_, query) => {
        const [resumen, ingresos, ocupacion, calificaciones] =
          await Promise.all(
            ['resumen', 'ingresos', 'ocupacion', 'calificaciones'].map(
              async (ruta) => (await get(ruta, query).expect(200)).body,
            ),
          );

        for (const reporte of [ingresos, ocupacion, calificaciones]) {
          expect(reporte.periodo).toEqual(resumen.periodo);
          expect(
            new Set(reporte.bienes.map((fila: Fila) => fila.bienId)),
          ).toEqual(new Set(resumen.bienes.map((fila: Fila) => fila.bienId)));
        }

        const ingresoDe = porBien(ingresos.bienes);
        const ocupacionDe = porBien(ocupacion.bienes);
        const calificacionDe = porBien(calificaciones.bienes);
        for (const fila of resumen.bienes as Fila[]) {
          expect(fila.ingresos).toBe(ingresoDe.get(fila.bienId)!.ingresos);
          expect(fila.tasaOcupacion).toBe(
            ocupacionDe.get(fila.bienId)!.tasaOcupacion,
          );
          expect(fila.calificacionPromedio).toBe(
            calificacionDe.get(fila.bienId)!.promedio,
          );
          expect(fila.totalResenas).toBe(
            calificacionDe.get(fila.bienId)!.totalResenas,
          );
        }
      },
    );
  });
});
