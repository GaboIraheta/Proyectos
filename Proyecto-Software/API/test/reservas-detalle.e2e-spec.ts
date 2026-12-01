import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '@Prisma/services';
import { crearApp } from './helpers/crear-app.js';

/**
 * Detalle de una reserva para sus dos participantes (BE-27.2).
 *
 * Crea dos arrendadores y dos arrendatarios con sufijo único, un bien del
 * primer arrendador y una reserva del primer arrendatario sobre ese bien, y
 * borra todo al final. La reserva se inserta directamente: aquí solo importa
 * quién puede leerla, no cómo se solicitó.
 *
 * Además de la autorización y la pertenencia, comprueba el formato enriquecido
 * de BE-6.5 (bien, participantes, pago, depósito y finalización) con datos
 * reales en PostgreSQL: un bien con foto principal y reservas con distintos
 * pagos y un depósito.
 */
describe('GET /reservas/:id para los participantes (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const sufijo = Date.now().toString(36);
  const password = 'Str0ngPass';

  const usuario = (prefijo: string, rol: 'ARRENDADOR' | 'ARRENDATARIO') => ({
    nombreUsuario: `${prefijo}_${sufijo}`,
    email: `${prefijo}_${sufijo}@example.com`,
    password,
    rol,
  });
  const dueno = usuario('det_dueno', 'ARRENDADOR');
  const otroArrendador = usuario('det_otro_dueno', 'ARRENDADOR');
  const inquilino = usuario('det_inq', 'ARRENDATARIO');
  const otroInquilino = usuario('det_otro_inq', 'ARRENDATARIO');
  const emails = [dueno, otroArrendador, inquilino, otroInquilino].map(
    (u) => u.email,
  );

  const tokens = {
    dueno: '',
    otroArrendador: '',
    inquilino: '',
    otroInquilino: '',
  };
  let duenoId = '';
  let inquilinoId = '';
  let bienId = '';
  let reservaId = '';
  /** Bien con foto principal, para las reservas del formato enriquecido. */
  let bienConFotoId = '';

  const http = () => request(app.getHttpServer());

  const registrarYEntrar = async (datos: ReturnType<typeof usuario>) => {
    await http().post('/api/v1/users').send(datos).expect(201);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    return {
      token: login.body.accessToken as string,
      id: login.body.user.id as string,
    };
  };

  const consultar = (id: string, token?: string) => {
    const peticion = http().get(`/api/v1/reservas/${id}`);
    return token ? peticion.set('Authorization', `Bearer ${token}`) : peticion;
  };

  beforeAll(async () => {
    app = await crearApp();
    prisma = app.get(PrismaService);

    ({ token: tokens.dueno, id: duenoId } = await registrarYEntrar(dueno));
    ({ token: tokens.otroArrendador } = await registrarYEntrar(otroArrendador));
    ({ token: tokens.inquilino, id: inquilinoId } =
      await registrarYEntrar(inquilino));
    ({ token: tokens.otroInquilino } = await registrarYEntrar(otroInquilino));

    bienId = (
      await prisma.bien.create({
        data: {
          arrendadorId: duenoId,
          tipo: 'PROPIEDAD',
          categoria: 'Casa',
          titulo: `Detalle ${sufijo}`,
          descripcion: 'Bien de prueba e2e',
          precio: 50,
          unidadCobro: 'NOCHE',
          departamento: 'San Salvador',
          municipio: 'San Salvador',
        },
      })
    ).id;

    reservaId = (
      await prisma.reserva.create({
        data: {
          bienId,
          arrendatarioId: inquilinoId,
          fechaInicio: new Date('2027-01-10T00:00:00.000Z'),
          fechaFin: new Date('2027-01-12T00:00:00.000Z'),
          estado: 'CONFIRMADA',
        },
      })
    ).id;
  });

  afterAll(async () => {
    // Si beforeAll falló antes de crear algo, los ids siguen vacíos. Pagos y
    // depósitos impiden borrar su reserva, así que van primero. Las fotos se
    // borran en cascada con el bien.
    const bienes = [bienId, bienConFotoId].filter(Boolean);
    if (bienes.length > 0) {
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

  it('el arrendatario de la reserva la consulta: 200', async () => {
    const res = await consultar(reservaId, tokens.inquilino).expect(200);

    expect(res.body).toMatchObject({
      id: reservaId,
      bienId,
      arrendatarioId: inquilinoId,
      estado: 'CONFIRMADA',
      fechaInicio: '2027-01-10',
      fechaFin: '2027-01-12',
    });
  });

  it('el arrendador dueño del bien la consulta: 200, con la misma reserva', async () => {
    const delInquilino = await consultar(reservaId, tokens.inquilino).expect(
      200,
    );
    const delDueno = await consultar(reservaId, tokens.dueno).expect(200);

    expect(delDueno.body).toEqual(delInquilino.body);
  });

  it('otro arrendatario recibe 404', async () => {
    const res = await consultar(reservaId, tokens.otroInquilino).expect(404);
    expect(res.body.message).toBe('La reserva no existe.');
  });

  it('otro arrendador recibe 404', async () => {
    const res = await consultar(reservaId, tokens.otroArrendador).expect(404);
    expect(res.body.message).toBe('La reserva no existe.');
  });

  it('una reserva inexistente responde 404', async () => {
    await consultar(randomUUID(), tokens.dueno).expect(404);
    await consultar(randomUUID(), tokens.inquilino).expect(404);
  });

  it('una reserva ajena y una inexistente responden exactamente igual', async () => {
    const ajena = await consultar(reservaId, tokens.otroArrendador).expect(404);
    const inexistente = await consultar(
      randomUUID(),
      tokens.otroArrendador,
    ).expect(404);

    expect(ajena.body).toEqual(inexistente.body);
  });

  it('sin sesión responde 401', async () => {
    await consultar(reservaId).expect(401);
  });

  it('un UUID inválido responde 400, con cualquiera de los dos roles', async () => {
    await consultar('no-es-uuid', tokens.inquilino).expect(400);
    await consultar('no-es-uuid', tokens.dueno).expect(400);
  });

  it('POST /reservas sigue siendo solo para ARRENDATARIO: un arrendador recibe 403', async () => {
    await http()
      .post('/api/v1/reservas')
      .set('Authorization', `Bearer ${tokens.dueno}`)
      .send({ bienId, fechaInicio: '2027-02-10', fechaFin: '2027-02-12' })
      .expect(403);
    expect(await prisma.reserva.count({ where: { bienId } })).toBe(1);
  });

  it('GET /reservas/mias sigue siendo solo para ARRENDATARIO: un arrendador recibe 403', async () => {
    await http()
      .get('/api/v1/reservas/mias')
      .set('Authorization', `Bearer ${tokens.dueno}`)
      .expect(403);
  });

  describe('formato enriquecido de BE-6.5', () => {
    const FOTO_PRINCIPAL = `/uploads/bienes/detalle-${sufijo}/principal.jpg`;
    const FINALIZADA_EN = '2027-02-12T18:30:00.000Z';
    /** FINALIZADA, con pago exitoso y depósito. */
    let completaId = '';
    let pagoCompletoId = '';
    /** Un pago exitoso y, después, un intento rechazado. */
    let exitosoYFallidoId = '';
    let pagoExitosoId = '';
    /** Solo intentos sin éxito: el más reciente queda PENDIENTE. */
    let sinExitoId = '';
    let pagoMasRecienteId = '';

    const crearReserva = async (
      inicio: string,
      fin: string,
      estado: 'CONFIRMADA' | 'FINALIZADA' | 'EN_COLA',
      finalizadaEn?: string,
    ) =>
      (
        await prisma.reserva.create({
          data: {
            bienId: bienConFotoId,
            arrendatarioId: inquilinoId,
            fechaInicio: new Date(`${inicio}T00:00:00.000Z`),
            fechaFin: new Date(`${fin}T00:00:00.000Z`),
            estado,
            ...(finalizadaEn ? { finalizadaEn: new Date(finalizadaEn) } : {}),
          },
        })
      ).id;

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

    beforeAll(async () => {
      bienConFotoId = (
        await prisma.bien.create({
          data: {
            arrendadorId: duenoId,
            tipo: 'EQUIPO',
            categoria: 'Herramientas',
            titulo: `Taladro ${sufijo}`,
            descripcion: 'Bien de prueba e2e con fotos',
            precio: 75.5,
            unidadCobro: 'DIA',
            departamento: 'San Salvador',
            municipio: 'San Salvador',
            // La principal no es la primera por orden: así se comprueba que
            // se elige por esPrincipal.
            fotos: {
              create: [
                { url: `/uploads/bienes/detalle-${sufijo}/otra.jpg`, orden: 0 },
                { url: FOTO_PRINCIPAL, orden: 1, esPrincipal: true },
              ],
            },
          },
        })
      ).id;

      // Las CONFIRMADA y FINALIZADA de un mismo bien no comparten días
      // (reserva_sin_solape), y cada reserva tiene a lo sumo un pago
      // SIMULADO_EXITOSO (Pagos_un_exitoso_por_reserva_key).
      completaId = await crearReserva(
        '2027-02-10',
        '2027-02-12',
        'FINALIZADA',
        FINALIZADA_EN,
      );
      pagoCompletoId = await crearPago(
        completaId,
        'SIMULADO_EXITOSO',
        '2027-02-01T10:00:00.000Z',
        150.75,
      );
      await prisma.deposito.create({
        data: {
          reservaId: completaId,
          importeOriginal: 50.25,
          importeLiberado: 50.25,
          estado: 'LIBERADO',
        },
      });

      exitosoYFallidoId = await crearReserva(
        '2027-03-01',
        '2027-03-02',
        'CONFIRMADA',
      );
      pagoExitosoId = await crearPago(
        exitosoYFallidoId,
        'SIMULADO_EXITOSO',
        '2027-02-20T10:00:00.000Z',
        151,
      );
      await crearPago(
        exitosoYFallidoId,
        'SIMULADO_RECHAZADO',
        '2027-02-21T10:00:00.000Z',
        151,
      );

      sinExitoId = await crearReserva('2027-04-01', '2027-04-02', 'EN_COLA');
      await crearPago(
        sinExitoId,
        'SIMULADO_RECHAZADO',
        '2027-03-20T10:00:00.000Z',
        151,
      );
      pagoMasRecienteId = await crearPago(
        sinExitoId,
        'PENDIENTE',
        '2027-03-21T10:00:00.000Z',
        151,
      );
    });

    it('los dos participantes reciben el mismo detalle: bien, participantes, pago, depósito y finalización', async () => {
      const delInquilino = await consultar(completaId, tokens.inquilino).expect(
        200,
      );
      const delDueno = await consultar(completaId, tokens.dueno).expect(200);

      expect(delDueno.body).toEqual(delInquilino.body);
      expect(delInquilino.body).toMatchObject({
        id: completaId,
        estado: 'FINALIZADA',
        finalizadaEn: FINALIZADA_EN,
        bien: {
          id: bienConFotoId,
          titulo: `Taladro ${sufijo}`,
          fotoPrincipalUrl: FOTO_PRINCIPAL,
          precio: 75.5,
          unidadCobro: 'DIA',
        },
        arrendatario: {
          id: inquilinoId,
          nombreUsuario: inquilino.nombreUsuario,
        },
        arrendador: { id: duenoId, nombreUsuario: dueno.nombreUsuario },
        pago: { id: pagoCompletoId, estado: 'SIMULADO_EXITOSO', total: 150.75 },
        deposito: { estado: 'LIBERADO', importeOriginal: 50.25 },
      });
      // Los importes llegan como número, no como cadena.
      expect(typeof delInquilino.body.bien.precio).toBe('number');
      expect(typeof delInquilino.body.pago.total).toBe('number');
      expect(typeof delInquilino.body.deposito.importeOriginal).toBe('number');
    });

    it('sin foto principal, pagos, depósito ni finalización: null en cada campo', async () => {
      for (const token of [tokens.inquilino, tokens.dueno]) {
        const res = await consultar(reservaId, token).expect(200);

        expect(res.body).toMatchObject({
          finalizadaEn: null,
          bien: {
            id: bienId,
            titulo: `Detalle ${sufijo}`,
            fotoPrincipalUrl: null,
            precio: 50,
            unidadCobro: 'NOCHE',
          },
          arrendatario: {
            id: inquilinoId,
            nombreUsuario: inquilino.nombreUsuario,
          },
          arrendador: { id: duenoId, nombreUsuario: dueno.nombreUsuario },
          pago: null,
          deposito: null,
        });
      }
    });

    it('prefiere el pago exitoso aunque haya un intento rechazado posterior', async () => {
      const res = await consultar(exitosoYFallidoId, tokens.dueno).expect(200);

      expect(res.body.pago).toEqual({
        id: pagoExitosoId,
        estado: 'SIMULADO_EXITOSO',
        total: 151,
      });
    });

    it('sin pago exitoso, devuelve el intento más reciente', async () => {
      const res = await consultar(sinExitoId, tokens.inquilino).expect(200);

      expect(res.body.pago).toEqual({
        id: pagoMasRecienteId,
        estado: 'PENDIENTE',
        total: 151,
      });
    });

    it('un usuario ajeno recibe 404 sin ningún dato de la reserva', async () => {
      for (const token of [tokens.otroArrendador, tokens.otroInquilino]) {
        const res = await consultar(completaId, token).expect(404);

        expect(res.body.message).toBe('La reserva no existe.');
        for (const campo of [
          'id',
          'bien',
          'arrendatario',
          'arrendador',
          'pago',
          'deposito',
        ]) {
          expect(res.body).not.toHaveProperty(campo);
        }
        const cuerpo = JSON.stringify(res.body);
        for (const dato of [
          completaId,
          dueno.nombreUsuario,
          inquilino.nombreUsuario,
          FOTO_PRINCIPAL,
        ]) {
          expect(cuerpo).not.toContain(dato);
        }
      }
    });
  });
});
