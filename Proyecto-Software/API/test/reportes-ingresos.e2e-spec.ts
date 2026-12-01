import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { crearApp } from './helpers/crear-app.js';
import { PrismaService } from '@Prisma/services';

/**
 * Reporte de ingresos contra la base real (DATABASE_URL).
 *
 * Replica la forma de los datos de prueba de DB-23.1 (mismos importes, estados
 * y desfases en días) con usuarios y bienes propios, en vez de depender de que
 * el seed se haya cargado hoy: las fechas del seed son relativas al día de
 * carga, y con datos de otro día los totales cambian. Así los números de los
 * criterios de aceptación son exactos en cualquier base:
 *
 *   ULTIMO_MES   -> ingresos 250.00 y retenido 50.00
 *   ULTIMO_ANIO  -> ingresos 330.00 y retenido 65.00
 *
 * Un tercer arrendador, con un solo bien y pagos en 2031, prueba los bordes del
 * periodo. Todo se borra al final.
 */
describe('GET /reportes/ingresos (e2e)', () => {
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
  const arrendadorA = usuario('ing_a', 'ARRENDADOR');
  const arrendadorB = usuario('ing_b', 'ARRENDADOR');
  const arrendadorC = usuario('ing_c', 'ARRENDADOR');
  const arrendatario = usuario('ing_inq', 'ARRENDATARIO');

  const sesion = {
    A: { token: '', id: '' },
    B: { token: '', id: '' },
    C: { token: '', id: '' },
    inquilino: { token: '', id: '' },
  };

  const MS_POR_DIA = 24 * 60 * 60 * 1000;
  /** Instante de hace `n` días, como el seed de DB-23.1. */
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
    camara: '',
    limite: '',
  };

  const datosBien = (duenoId: string, titulo: string) => ({
    arrendadorId: duenoId,
    tipo: 'EQUIPO' as const,
    categoria: 'Pruebas',
    titulo,
    descripcion: 'Bien de prueba e2e',
    precio: 10,
    unidadCobro: 'DIA' as const,
    departamento: 'San Salvador',
    municipio: 'San Salvador',
  });

  const crearBien = async (duenoId: string, titulo: string) =>
    (await prisma.bien.create({ data: datosBien(duenoId, titulo) })).id;

  const crearReserva = async (
    bienId: string,
    estado: 'FINALIZADA' | 'CANCELADA' | 'CONFIRMADA',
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
        },
      })
    ).id;

  const crearPago = (
    reservaId: string,
    estado: 'SIMULADO_EXITOSO' | 'SIMULADO_RECHAZADO',
    alquiler: string,
    deposito: string,
    fechaHora: Date,
  ) => {
    const exitoso = estado === 'SIMULADO_EXITOSO';
    return prisma.pago.create({
      data: {
        reservaId,
        modalidad: 'TARJETA',
        importeAlquiler: alquiler,
        importeDeposito: deposito,
        total: (Number(alquiler) + Number(deposito)).toFixed(2),
        estado,
        fechaHora,
        comprobanteId: exitoso ? randomUUID() : null,
        ultimosCuatro: exitoso ? '4242' : '0002',
        motivoRechazo: exitoso ? null : 'Tarjeta rechazada.',
      },
    });
  };

  const crearDeposito = (
    reservaId: string,
    estado: 'RETENIDO' | 'PARCIALMENTE_RETENIDO' | 'LIBERADO',
    original: string,
    retenido: string,
    fechaResolucion: Date,
    resueltoPorId: string,
  ) =>
    prisma.deposito.create({
      data: {
        reservaId,
        resueltoPorId,
        importeOriginal: original,
        importeRetenido: retenido,
        importeLiberado: (Number(original) - Number(retenido)).toFixed(2),
        estado,
        justificacion: estado === 'LIBERADO' ? null : 'Daños.',
        fechaResolucion,
      },
    });

  const consultar = (query = '', token = sesion.A.token) =>
    request(app.getHttpServer())
      .get(`/api/v1/reportes/ingresos${query}`)
      .set('Authorization', `Bearer ${token}`);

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

    // Bienes 1 a 4 del arrendador A y el 5 del B, como en el seed.
    bienes.salon = await crearBien(sesion.A.id, `Salón de eventos ${sufijo}`);
    bienes.taladro = await crearBien(
      sesion.A.id,
      `Taladro industrial ${sufijo}`,
    );
    bienes.proyector = await crearBien(sesion.A.id, `Proyector 4K ${sufijo}`);
    bienes.mesa = await crearBien(sesion.A.id, `Mesa de sonido ${sufijo}`);
    bienes.camara = await crearBien(sesion.B.id, `Cámara 360 ${sufijo}`);
    bienes.limite = await crearBien(sesion.C.id, `Bien límite ${sufijo}`);

    // R1: pago de 100.00 hace 29 días y depósito RETENIDO de 50.00 hace 24.
    const r1 = await crearReserva(bienes.salon, 'FINALIZADA', 29, 25);
    await crearPago(r1, 'SIMULADO_EXITOSO', '100.00', '50.00', haceDias(29));
    await crearDeposito(
      r1,
      'RETENIDO',
      '50.00',
      '50.00',
      haceDias(24),
      sesion.A.id,
    );

    // R2: pago de 150.00 hace 20 días; el depósito se LIBERÓ, así que no suma.
    const r2 = await crearReserva(bienes.salon, 'FINALIZADA', 19, 15);
    await crearPago(r2, 'SIMULADO_EXITOSO', '150.00', '60.00', haceDias(20));
    await crearDeposito(
      r2,
      'LIBERADO',
      '60.00',
      '0.00',
      haceDias(14),
      sesion.A.id,
    );

    // R3: pago RECHAZADO de 200.00: no suma.
    const r3 = await crearReserva(bienes.salon, 'CANCELADA', 9, 0);
    await crearPago(r3, 'SIMULADO_RECHAZADO', '200.00', '0.00', haceDias(5));

    // R4: pago de 80.00 hace 105 días (solo entra en el último año) y depósito
    // PARCIALMENTE_RETENIDO de 15.00 hace 99.
    const r4 = await crearReserva(bienes.taladro, 'FINALIZADA', 104, 100);
    await crearPago(r4, 'SIMULADO_EXITOSO', '80.00', '25.00', haceDias(105));
    await crearDeposito(
      r4,
      'PARCIALMENTE_RETENIDO',
      '25.00',
      '15.00',
      haceDias(99),
      sesion.A.id,
    );

    // R5: 500.00 del arrendador B, que A nunca debe ver.
    const r5 = await crearReserva(bienes.camara, 'CONFIRMADA', 29, 0);
    await crearPago(r5, 'SIMULADO_EXITOSO', '500.00', '0.00', haceDias(10));

    // Bordes del periodo (arrendador C), en horas de El Salvador (UTC-6):
    // el 2031-03-10 va de 2031-03-10T06:00Z a 2031-03-11T05:59:59.999Z.
    const instantes = {
      diaAnteriorUltimoMs: new Date('2031-03-10T05:59:59.999Z'),
      primerMsDelDia: new Date('2031-03-10T06:00:00.000Z'),
      mediodia: new Date('2031-03-10T18:00:00.000Z'),
      ultimoMsDelDia: new Date('2031-03-11T05:59:59.999Z'),
      diaSiguientePrimerMs: new Date('2031-03-11T06:00:00.000Z'),
    };
    const pagoLimite = async (monto: string, fecha: Date) =>
      crearPago(
        await crearReserva(bienes.limite, 'CANCELADA', 1, 0),
        'SIMULADO_EXITOSO',
        monto,
        '0.00',
        fecha,
      );
    await pagoLimite('1.00', instantes.diaAnteriorUltimoMs); // fuera
    await pagoLimite('2.00', instantes.primerMsDelDia); // dentro
    await pagoLimite('0.10', instantes.mediodia); // dentro
    await pagoLimite('0.20', instantes.mediodia); // dentro
    await pagoLimite('4.00', instantes.ultimoMsDelDia); // dentro
    await pagoLimite('8.00', instantes.diaSiguientePrimerMs); // fuera

    const depositoLimite = async (monto: string, fecha: Date) =>
      crearDeposito(
        await crearReserva(bienes.limite, 'CANCELADA', 1, 0),
        'RETENIDO',
        '10.00',
        monto,
        fecha,
        sesion.C.id,
      );
    await depositoLimite('1.00', instantes.diaAnteriorUltimoMs); // fuera
    await depositoLimite('2.50', instantes.primerMsDelDia); // dentro
    await depositoLimite('3.50', instantes.ultimoMsDelDia); // dentro
    await depositoLimite('8.00', instantes.diaSiguientePrimerMs); // fuera
  });

  afterAll(async () => {
    // Si beforeAll falló antes de crear algo, los ids siguen vacíos: filtrarlos
    // evita un segundo error que taparía el original.
    const ids = Object.values(bienes).filter(Boolean);
    if (ids.length > 0) {
      const delBien = { reserva: { bienId: { in: ids } } };
      await prisma.pago.deleteMany({ where: delBien });
      await prisma.deposito.deleteMany({ where: delBien });
      await prisma.reserva.deleteMany({ where: { bienId: { in: ids } } });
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

  const titulos = (cuerpo: { bienes: { titulo: string }[] }) =>
    cuerpo.bienes.map((bien) => bien.titulo.replace(` ${sufijo}`, ''));

  describe('acceso', () => {
    it('un arrendador pasa el guard', async () => {
      await consultar().expect(200);
    });

    it('un arrendatario recibe 403', async () => {
      await consultar('', sesion.inquilino.token).expect(403);
    });

    it('sin token recibe 401', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/reportes/ingresos')
        .expect(401);
    });

    it('rechaza un arrendadorId en la query: el arrendador sale del token', async () => {
      await consultar(`?arrendadorId=${sesion.B.id}`).expect(400);
    });
  });

  describe('con los datos de prueba del panel', () => {
    it('ULTIMO_MES: ingresos 250.00, retenido 50.00 y el Salón primero', async () => {
      const res = await consultar('?periodo=ULTIMO_MES').expect(200);

      expect(res.body).toMatchObject({
        periodo: {
          desde: texto(diaHace(29)),
          hasta: texto(hoy()),
        },
        moneda: 'USD',
        totalIngresos: 250,
        totalDepositoRetenido: 50,
        totalBienes: 4,
      });
      expect(res.body.bienes[0]).toEqual({
        bienId: bienes.salon,
        titulo: `Salón de eventos ${sufijo}`,
        ingresos: 250,
        depositoRetenido: 50,
      });
    });

    it('sin parámetros usa el último mes', async () => {
      const res = await consultar().expect(200);

      expect(res.body.totalIngresos).toBe(250);
      expect(res.body.periodo.desde).toBe(texto(diaHace(29)));
    });

    it('ULTIMOS_3_MESES: el pago de hace 105 días todavía no entra', async () => {
      const res = await consultar('?periodo=ULTIMOS_3_MESES').expect(200);

      expect(res.body.totalIngresos).toBe(250);
      expect(res.body.totalDepositoRetenido).toBe(50);
    });

    it('ULTIMO_ANIO: ingresos 330.00 y retenido 65.00', async () => {
      const res = await consultar('?periodo=ULTIMO_ANIO').expect(200);

      expect(res.body).toMatchObject({
        totalIngresos: 330,
        totalDepositoRetenido: 65,
        totalBienes: 4,
      });
      expect(titulos(res.body).slice(0, 2)).toEqual([
        'Salón de eventos',
        'Taladro industrial',
      ]);
      expect(res.body.bienes[1]).toMatchObject({
        ingresos: 80,
        depositoRetenido: 15,
      });
    });

    it('no suma el pago rechazado, el depósito liberado ni el importe del depósito', async () => {
      const res = await consultar('?periodo=ULTIMO_ANIO').expect(200);
      const salon = res.body.bienes.find(
        (bien: { bienId: string }) => bien.bienId === bienes.salon,
      );

      // 100.00 + 150.00: sin los 200.00 rechazados, sin los 50.00 y 60.00 del
      // depósito de los pagos, y sin el depósito liberado de 60.00.
      expect(salon).toMatchObject({ ingresos: 250, depositoRetenido: 50 });
    });

    it('a igual ingreso ordena por título de la A a la Z', async () => {
      const res = await consultar('?periodo=ULTIMO_MES').expect(200);

      // Salón con 250.00 y los otros tres en 0.00, por título.
      expect(titulos(res.body)).toEqual([
        'Salón de eventos',
        'Mesa de sonido',
        'Proyector 4K',
        'Taladro industrial',
      ]);
    });

    it('un periodo sin pagos devuelve 200 con cada bien en 0.00', async () => {
      const res = await consultar(
        '?periodo=RANGO&desde=2020-01-01&hasta=2020-01-31',
      ).expect(200);

      expect(res.body).toMatchObject({
        periodo: { desde: '2020-01-01', hasta: '2020-01-31' },
        totalIngresos: 0,
        totalDepositoRetenido: 0,
        totalBienes: 4,
      });
      for (const bien of res.body.bienes) {
        expect(bien.ingresos).toBe(0);
        expect(bien.depositoRetenido).toBe(0);
      }
    });
  });

  describe('aislamiento entre arrendadores', () => {
    it('el arrendador A no recibe el bien del B ni sus 500.00', async () => {
      const res = await consultar('?periodo=ULTIMO_ANIO').expect(200);

      expect(
        res.body.bienes.map((bien: { bienId: string }) => bien.bienId),
      ).not.toContain(bienes.camara);
      expect(titulos(res.body)).not.toContain('Cámara 360');
      expect(res.body.totalIngresos).toBe(330);
    });

    it('el arrendador B solo ve su bien y sus 500.00', async () => {
      const res = await consultar('?periodo=ULTIMO_MES', sesion.B.token).expect(
        200,
      );

      expect(res.body).toMatchObject({
        totalIngresos: 500,
        totalDepositoRetenido: 0,
        totalBienes: 1,
      });
      expect(res.body.bienes[0]).toMatchObject({
        bienId: bienes.camara,
        ingresos: 500,
      });
    });
  });

  describe('bordes del periodo', () => {
    const dia = '?periodo=RANGO&desde=2031-03-10&hasta=2031-03-10';

    it('suma desde el primer instante del día hasta el último, en hora de El Salvador', async () => {
      const res = await consultar(dia, sesion.C.token).expect(200);

      // 2.00 (00:00:00.000) + 0.10 + 0.20 + 4.00 (23:59:59.999). Quedan fuera
      // 1.00 (un milisegundo antes) y 8.00 (el primer instante del día siguiente).
      expect(res.body.bienes).toEqual([
        {
          bienId: bienes.limite,
          titulo: `Bien límite ${sufijo}`,
          ingresos: 6.3,
          depositoRetenido: 6,
        },
      ]);
      expect(res.body.totalIngresos).toBe(6.3);
      expect(res.body.totalDepositoRetenido).toBe(6);
    });

    it('un rango que termina el día anterior deja fuera el pago del primer instante', async () => {
      const res = await consultar(
        '?periodo=RANGO&desde=2031-03-09&hasta=2031-03-09',
        sesion.C.token,
      ).expect(200);

      // Solo el pago de 1.00, a un milisegundo de terminar el día 9.
      expect(res.body.totalIngresos).toBe(1);
      expect(res.body.totalDepositoRetenido).toBe(1);
    });

    it('un rango de varios días suma cada pago una sola vez', async () => {
      const res = await consultar(
        '?periodo=RANGO&desde=2031-03-09&hasta=2031-03-11',
        sesion.C.token,
      ).expect(200);

      // 1.00 + 2.00 + 0.10 + 0.20 + 4.00 + 8.00.
      expect(res.body.totalIngresos).toBe(15.3);
      // 1.00 + 2.50 + 3.50 + 8.00.
      expect(res.body.totalDepositoRetenido).toBe(15);
    });
  });

  describe('errores 400', () => {
    it.each([
      ['RANGO sin fechas', '?periodo=RANGO', 'Completa las fechas del rango.'],
      [
        'formato inválido',
        '?periodo=RANGO&desde=01-10-2026&hasta=2026-10-31',
        'Usa el formato AAAA-MM-DD.',
      ],
      [
        'fecha final anterior a la inicial',
        '?periodo=RANGO&desde=2026-10-31&hasta=2026-10-01',
        'La fecha final no puede ser anterior a la inicial.',
      ],
      [
        'más de 365 días',
        '?periodo=RANGO&desde=2026-01-01&hasta=2027-01-01',
        'El rango no puede ser mayor a 365 días.',
      ],
    ])('%s: mensaje exacto', async (_caso, query, mensaje) => {
      const res = await consultar(query).expect(400);

      expect(res.body.message).toBe(mensaje);
    });

    it('un rango de 365 días es válido', async () => {
      await consultar(
        '?periodo=RANGO&desde=2026-01-01&hasta=2026-12-31',
      ).expect(200);
    });
  });

  it('un arrendador sin bienes activos recibe una lista vacía y totales en 0', async () => {
    // El arrendatario del seed de pruebas no tiene bienes; se prueba con un
    // arrendador nuevo y sin publicaciones.
    const sinBienes = usuario('ing_vacio', 'ARRENDADOR');
    const { token } = await registrarYEntrar(sinBienes);

    try {
      const res = await consultar('', token).expect(200);

      expect(res.body).toMatchObject({
        moneda: 'USD',
        totalIngresos: 0,
        totalDepositoRetenido: 0,
        totalBienes: 0,
        bienes: [],
      });
    } finally {
      await prisma.usuario.deleteMany({ where: { email: sinBienes.email } });
    }
  });
});
